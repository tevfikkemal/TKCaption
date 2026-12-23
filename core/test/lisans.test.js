'use strict';
// Panel tarafi lisans kurallari: sahte sunucu + kendi imza anahtari, gecici veri klasoru
const assert = require('assert');
const crypto = require('crypto');
const fs = require('fs');
const http = require('http');
const os = require('os');
const path = require('path');
const zlib = require('zlib');

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), 'tkc-lisans-'));
process.env.TKCAPTION_HOME = TMP;
const L = require('../src/lisans.js');

const gomulu = L.ayar.acikAnahtar, canliUrl = L.ayar.url;
const { privateKey, publicKey } = crypto.generateKeyPairSync('ed25519');
L.ayar.acikAnahtar = publicKey.export({ type: 'spki', format: 'der' }).toString('base64');
const paketYap = (surum, ek) => zlib.gzipSync(JSON.stringify({ surum, dosyalar: Object.assign({
  'SURUM.txt': Buffer.from(surum).toString('base64'), 'pro.js': Buffer.from('// ' + surum).toString('base64'), 'kurgu/a.txt': 'eA==' }, ek) }));

const S = { paket: paketYap('1.0.0'), surum: '1.0.0', bitis: Date.now() + 100 * L.GUN, verildi: Date.now(), red: null, sayac: {} };
function belge(ek) {
  const g = Buffer.from(JSON.stringify(Object.assign({ v: 1, makine: L.makine(), bitis: S.bitis, verildi: S.verildi, surum: S.surum,
    sha256: crypto.createHash('sha256').update(S.paket).digest('hex') }, ek))).toString('base64url');
  return g + '.' + crypto.sign(null, Buffer.from(g), privateKey).toString('base64url');
}
const srv = http.createServer((req, res) => {
  const yol = req.url.slice(1); S.sayac[yol] = (S.sayac[yol] || 0) + 1;
  req.resume(); req.on('end', () => {
    if (S.red && yol !== 'birak') { res.writeHead(S.red.durum || 403); return res.end(JSON.stringify({ hata: S.red.hata, mesaj: 'red: ' + S.red.hata })); }
    res.writeHead(200);
    res.end(yol === 'paket' ? (S.bozuk ? Buffer.from('bozuk') : S.paket) : JSON.stringify(yol === 'birak' ? { tamam: true } : { belge: S.belge || belge() }));
  });
});

let ok = 0, hata = 0;
async function t(ad, fn) {
  try { await fn(); console.log('  OK   ' + ad); ok++; } catch (e) { console.log('  HATA ' + ad + ' -> ' + e.message); hata++; }
}
const surum = () => fs.readFileSync(path.join(L.paketKlasoru(), 'SURUM.txt'), 'utf8');

srv.listen(0, '127.0.0.1', async () => {
  L.ayar.url = 'http://127.0.0.1:' + srv.address().port;
  await t('panele gomulu anahtar gecerli bir Ed25519 anahtari, adres https', () => {
    assert.equal(crypto.createPublicKey({ key: Buffer.from(gomulu, 'base64'), format: 'der', type: 'spki' }).asymmetricKeyType, 'ed25519');
    assert(/^https:/.test(canliUrl));
  });
  await t('makine kimligi 32 haneli ozet, her seferinde ayni', () => { assert(/^[a-f0-9]{32}$/.test(L.makine())); assert.equal(L.makine(), L.makine()); });
  await t('anahtar yokken kapali', () => assert.deepEqual(L.durum(), { etkin: false }));
  await t('red edilen anahtar kaydedilmez, sebep kullaniciya gelir', async () => {
    S.red = { hata: 'dolu' }; await assert.rejects(L.etkinlestir('TKC-1'), /red: dolu/); S.red = null; assert.deepEqual(L.durum(), { etkin: false });
  });
  await t('bozuk inen paket kurulmaz, lisans acilmaz', async () => {
    S.bozuk = true; await assert.rejects(L.etkinlestir('TKC-1'), /bozuk/); S.bozuk = false; assert.equal(L.durum().etkin, false);
  });
  await t('klasor disina yazan paket reddedilir', async () => {
    const iyi = S.paket; S.paket = paketYap('1.0.0', { '../../kacak.txt': 'eA==' });
    await assert.rejects(L.etkinlestir('TKC-1'), /geçersiz yol/); S.paket = iyi; assert(!fs.existsSync(path.join(TMP, 'kacak.txt')));
  });
  await t('etkinlestirme: Pro iner, yerlesir, 100 gun', async () => {
    const r = await L.etkinlestir(' tkc-1 '); L.yerlestir();
    assert.equal(r.paketDegisti, true); assert.equal(surum(), '1.0.0'); assert(fs.existsSync(path.join(L.paketKlasoru(), 'kurgu', 'a.txt')));
    const d = L.durum(); assert.equal(d.etkin, true); assert.equal(d.kalanGun, 100); assert.equal(d.anahtar, 'TKC-1');
  });
  await t('ayni gun sunucuya bir daha sorulmaz', async () => { const n = S.sayac.etkinlestir; await L.tazele(); assert.equal(S.sayac.etkinlestir, n); });
  const yarin = Date.now() + 1.5 * L.GUN;
  await t('internet yok / sunucu dusuk / cok deneme: lisans acik kalir', async () => {
    for (const r of [{ durum: 500, hata: 'sunucu' }, { durum: 429, hata: 'cok' }]) { S.red = r; await L.tazele(yarin); assert.equal(L.durum().etkin, true); }
    S.red = null; const u = L.ayar.url; L.ayar.url = 'http://127.0.0.1:1'; await L.tazele(yarin); L.ayar.url = u; assert.equal(L.durum().etkin, true);
  });
  await t('yeni surum acik panelin altindan degismez, yerlestirince gelir', async () => {
    S.paket = paketYap('1.1.0'); S.surum = '1.1.0'; assert.equal((await L.tazele(yarin)).paketDegisti, true);
    assert.equal(surum(), '1.0.0'); L.yerlestir(); assert.equal(surum(), '1.1.0');
  });
  await t('oynanmis ve baska bilgisayara ait belge acmaz', () => {
    const y = path.join(TMP, 'pro', 'lisans.json'), eski = fs.readFileSync(y, 'utf8'), k = JSON.parse(eski);
    const [g, i] = k.belge.split('.'); const o = JSON.parse(Buffer.from(g, 'base64')); o.bitis += 1e12;
    fs.writeFileSync(y, JSON.stringify({ anahtar: k.anahtar, belge: Buffer.from(JSON.stringify(o)).toString('base64url') + '.' + i })); assert.equal(L.durum().etkin, false);
    fs.writeFileSync(y, JSON.stringify({ anahtar: k.anahtar, belge: belge({ makine: 'f'.repeat(32) }) })); assert.equal(L.durum().etkin, false);
    fs.writeFileSync(y, eski); assert.equal(L.durum().etkin, true);
  });
  await t('suresi dolunca internetsiz de kapanir, sebebi yazar', () => { const d = L.durum(S.bitis + 1); assert.equal(d.etkin, false); assert(/süresi doldu/.test(d.sebep)); });
  await t('iptal edilen lisans ilk tazelemede kapanir, anahtar hatirlanir', async () => {
    S.red = { hata: 'iptal' }; assert.equal((await L.tazele(yarin)).kapandi, true); S.red = null;
    const d = L.durum(); assert.equal(d.etkin, false); assert.equal(d.anahtar, 'TKC-1'); assert.equal(d.sebep, 'red: iptal');
  });
  await t('kaldirinca sunucuya bildirilir, dosyalar silinir', async () => {
    await L.etkinlestir('TKC-1'); L.yerlestir(); await L.kaldir();
    assert.equal(S.sayac.birak, 1); assert.deepEqual(L.durum(), { etkin: false }); assert(!fs.existsSync(L.paketKlasoru()));
  });
  srv.close(); fs.rmSync(TMP, { recursive: true, force: true });
  console.log('\n' + ok + ' gecti, ' + hata + ' kaldi'); process.exit(hata ? 1 : 0);
});
