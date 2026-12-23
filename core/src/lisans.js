'use strict';
/**
 * TK Caption Pro lisansi — panel tarafi.
 *
 * Anahtar bir kez girilir; sunucu bu bilgisayara IMZALI bir belge verir ve
 * Pro paketini indirir. Belge gomulu acik anahtarla dogrulandigi icin panel
 * internetsiz de acilir; internet varsa gunde bir tazelenir (yenileme, iptal
 * ve yeni Pro surumu boyle ogrenilir).
 *
 * Paket eklenti klasorune degil VERI klasorune iner: ZXP kurulumunda eklenti
 * klasoru (Program Files) yazilamaz.
 *
 * Gizlilik: sunucuya anahtar, bilgisayar kimliginin OZETI ve isletim sistemi
 * adi gider. Ses, proje ya da dosya adi gitmez.
 */
const crypto = require('crypto');
const fs = require('fs');
const http = require('http');
const https = require('https');
const os = require('os');
const path = require('path');
const zlib = require('zlib');
const { execFileSync } = require('child_process');
const { dataRoot } = require('./models.js');

const GUN = 86400000;
const ayar = {
  url: 'https://labs.tkcreative.io/api/lisans',
  acikAnahtar: 'MCowBQYDK2VwAyEAYcWzNqA7ayNwArC9HvwBRhXoknHLmTY9zkvgpixsrJA='
};

const klasor = () => path.join(dataRoot(), 'pro');
const kayitYolu = () => path.join(klasor(), 'lisans.json');
const paketKlasoru = () => path.join(klasor(), 'paket');
const yeniKlasoru = () => path.join(klasor(), 'paket.yeni');

let _makine = null;
/** Bilgisayarin degismeyen kimligi, ozetlenmis (32 hane). Okunamazsa bu kuruluma ozel rastgele kimlik. */
function makine() {
  if (_makine) return _makine;
  let ham = '';
  try {
    if (process.platform === 'win32') {
      ham = /MachineGuid\s+REG_SZ\s+(\S+)/.exec(execFileSync('reg', ['query', 'HKLM\\SOFTWARE\\Microsoft\\Cryptography', '/v', 'MachineGuid', '/reg:64'],
        { encoding: 'utf8', windowsHide: true, timeout: 5000 }))[1];
    } else {
      ham = /"IOPlatformUUID" = "([^"]+)"/.exec(execFileSync('/usr/sbin/ioreg', ['-rd1', '-c', 'IOPlatformExpertDevice'],
        { encoding: 'utf8', timeout: 5000 }))[1];
    }
  } catch (_) {
    const p = path.join(klasor(), 'kimlik.txt');
    try { ham = fs.readFileSync(p, 'utf8'); } catch (e) {
      ham = crypto.randomBytes(16).toString('hex');
      fs.mkdirSync(klasor(), { recursive: true });
      fs.writeFileSync(p, ham);
    }
  }
  _makine = crypto.createHash('sha256').update('tkcaption:' + ham.trim()).digest('hex').slice(0, 32);
  return _makine;
}

/** Imzasi tutan belgenin icerigi; tutmuyorsa null */
function belgeOku(belge) {
  try {
    const [govde, imza] = String(belge).split('.');
    const acik = crypto.createPublicKey({ key: Buffer.from(ayar.acikAnahtar, 'base64'), format: 'der', type: 'spki' });
    if (!crypto.verify(null, Buffer.from(govde), acik, Buffer.from(imza, 'base64'))) return null;
    return JSON.parse(Buffer.from(govde, 'base64').toString('utf8'));
  } catch (_) { return null; }
}

function kayitOku() {
  try { return JSON.parse(fs.readFileSync(kayitYolu(), 'utf8')); } catch (_) { return {}; }
}
function kayitYaz(k) {
  fs.mkdirSync(klasor(), { recursive: true });
  fs.writeFileSync(kayitYolu(), JSON.stringify(k));
}

/** @returns {{etkin:boolean, anahtar?:string, bitis?:number, kalanGun?:number, sebep?:string}} */
function durum(simdi) {
  simdi = simdi || Date.now();
  const k = kayitOku();
  if (!k.anahtar) return { etkin: false };
  const b = belgeOku(k.belge);
  if (!b || b.makine !== makine()) return { etkin: false, anahtar: k.anahtar, sebep: k.sebep || 'Lisans bu bilgisayarda etkin değil. Yeniden etkinleştirin.' };
  const o = { etkin: b.bitis > simdi, anahtar: k.anahtar, bitis: b.bitis, kalanGun: Math.ceil((b.bitis - simdi) / GUN) };
  if (!o.etkin) o.sebep = 'Lisansın süresi doldu. Yenileyince aynı anahtarla açılır.';
  return o;
}

function iste(yol, govde, onProgress) {
  return new Promise((resolve, reject) => {
    const veri = Buffer.from(JSON.stringify(govde));
    const req = (/^https:/.test(ayar.url) ? https : http).request(ayar.url + yol, {
      method: 'POST', headers: { 'Content-Type': 'application/json', 'Content-Length': veri.length, 'User-Agent': 'TKCaption' }
    }, (res) => {
      const p = []; let n = 0;
      const toplam = Number(res.headers['content-length']) || 0;
      res.on('data', (c) => { p.push(c); n += c.length; if (onProgress && toplam) onProgress(n / toplam); });
      res.on('error', reject);
      res.on('end', () => {
        const ham = Buffer.concat(p);
        if (res.statusCode === 200) return resolve(ham);
        let o = {};
        try { o = JSON.parse(ham.toString('utf8')); } catch (_) {}
        const e = new Error(o.mesaj || 'Lisans sunucusu yanıt vermedi (HTTP ' + res.statusCode + '). Biraz sonra yeniden deneyin.');
        // Yalniz sunucunun BILEREK reddettigi istek lisansi kapatir; 5xx ve sinir asimi kapatmaz
        if (['yok', 'iptal', 'bitti', 'dolu'].includes(o.hata)) e.red = o.hata;
        reject(e);
      });
    });
    req.on('error', () => reject(new Error('Lisans sunucusuna ulaşılamadı. İnternet bağlantınızı kontrol edin.')));
    req.setTimeout(20000, () => req.destroy(new Error('zaman aşımı')));
    req.end(veri);
  });
}

/** Paketi indirir, imzali belgedeki ozetle dogrular, KENARA koyar (bkz. yerlestir) */
async function paketIndir(anahtar, belge, onProgress) {
  const ham = await iste('/paket', { anahtar, makine: makine() }, onProgress);
  if (crypto.createHash('sha256').update(ham).digest('hex') !== belge.sha256) throw new Error('Pro paketi bozuk indi. Yeniden deneyin.');
  const paket = JSON.parse(zlib.gunzipSync(ham).toString('utf8'));
  const yeni = path.join(klasor(), 'paket.iniyor');
  fs.rmSync(yeni, { recursive: true, force: true });
  for (const ad of Object.keys(paket.dosyalar)) {
    const hedef = path.join(yeni, ad);
    if (path.relative(yeni, hedef).startsWith('..')) throw new Error('Pro paketinde geçersiz yol: ' + ad);
    fs.mkdirSync(path.dirname(hedef), { recursive: true });
    fs.writeFileSync(hedef, Buffer.from(paket.dosyalar[ad], 'base64'));
  }
  fs.rmSync(yeniKlasoru(), { recursive: true, force: true });
  fs.renameSync(yeni, yeniKlasoru());
}

/**
 * Inmis yeni paketi yerine gecirir. Panel, Pro'yu yuklemeden ONCE cagirir:
 * acik panelin dosyalari altindan degisirse eski ve yeni kod karisir.
 */
function yerlestir() {
  if (!fs.existsSync(yeniKlasoru())) return;
  fs.rmSync(paketKlasoru(), { recursive: true, force: true });
  fs.renameSync(yeniKlasoru(), paketKlasoru());
}

function kuruluSurum() {
  for (const k of [yeniKlasoru(), paketKlasoru()]) {
    try { return fs.readFileSync(path.join(k, 'SURUM.txt'), 'utf8').trim(); } catch (_) {}
  }
  return null;
}

/** Anahtari bu bilgisayarda etkinlestirir. @returns {Promise<{paketDegisti:boolean}>} */
async function etkinlestir(anahtar, onProgress) {
  const y = JSON.parse((await iste('/etkinlestir', { anahtar, makine: makine(), sistem: process.platform === 'win32' ? 'Windows' : 'Mac' })).toString('utf8'));
  const b = belgeOku(y.belge);
  if (!b || b.makine !== makine()) throw new Error('Lisans belgesi doğrulanamadı. TK Caption’ı güncelleyip yeniden deneyin.');
  const degisti = kuruluSurum() !== b.surum;
  if (degisti) await paketIndir(anahtar, b, onProgress);
  kayitYaz({ anahtar: String(anahtar).trim().toUpperCase(), belge: y.belge });
  return { paketDegisti: degisti };
}

/**
 * Panel acilisinda cagrilir. Belge bir gunden eskiyse sunucuya sorar.
 * Internet yoksa ya da sunucu dusukse hicbir sey degismez.
 */
async function tazele(simdi) {
  const k = kayitOku();
  const b = belgeOku(k.belge);
  if (!k.anahtar || !b || (simdi || Date.now()) - b.verildi < GUN) return { paketDegisti: false };
  try { return await etkinlestir(k.anahtar); }
  catch (e) {
    if (!e.red) return { paketDegisti: false };
    kayitYaz({ anahtar: k.anahtar, sebep: e.message });
    return { paketDegisti: false, kapandi: true };
  }
}

/** Bu bilgisayari lisanstan cikarir; yeri baska bilgisayara acilir */
async function kaldir() {
  const k = kayitOku();
  if (k.anahtar) await iste('/birak', { anahtar: k.anahtar, makine: makine() });
  fs.rmSync(kayitYolu(), { force: true });
  for (const y of [paketKlasoru(), yeniKlasoru()]) fs.rmSync(y, { recursive: true, force: true });
}

module.exports = { durum, etkinlestir, tazele, kaldir, yerlestir, paketKlasoru, makine, belgeOku, ayar, GUN };
