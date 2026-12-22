#!/usr/bin/env node
'use strict';
/**
 * Kurulu paneli SAHTE bir Premiere ile bastan sona calistirir.
 *
 * Birim testleri modulleri tek tek deniyor; panelin kendisi (main.js) ancak
 * Premiere icinde calisiyordu. Burada index.html jsdom'da, gercek Node ile
 * acilir, kopru cagrilarina sahte yanit verilir, "Altyazı Oluştur"a basilir.
 * Motor, model, boru hatti ve SRT GERCEK. Kurulu eklenti klasoru verildigi
 * icin paketin eksik dosyasi da burada ortaya cikar.
 *
 * Denemedigi tek sey Premiere'in kendisi: ses disa aktarma, sekansa koyma.
 *
 * Kullanim: node tools/panel-e2e.js <eklenti klasoru> <ses.wav> <tr|en> <cikti klasoru>
 * Gerekli:  jsdom (npm i --no-save jsdom)
 */
const fs = require('fs');
const path = require('path');
const { pathToFileURL } = require('url');
const { JSDOM, VirtualConsole } = require('jsdom');

const [EXT, WAV, DIL, CIKTI] = process.argv.slice(2, 6).map((a, i) => (i === 2 ? a : path.resolve(a)));
fs.mkdirSync(CIKTI, { recursive: true });
const SRT = path.join(CIKTI, 'e2e-' + DIL + '.srt');
const wavSn = (fs.statSync(WAV).size - 44) / fs.readFileSync(WAV).readUInt32LE(28);

const cagrilar = [];
const bilinmeyen = [];
/** Sahte Premiere: bridge.jsx'in dondurdugu alanlarla ayni */
function kopru(script) {
  const ad = (/^\s*(\w+)\(/.exec(script) || [])[1] || script.slice(0, 40);
  cagrilar.push(ad);
  const ok = (o) => JSON.stringify(Object.assign({ ok: true }, o));
  switch (ad) {
    case 'trPing': return ok({ bridgeVersion: 'e2e', appVersion: '26.3', appName: 'Premiere Pro', hasProject: true, hasSequence: true });
    case 'trSeqSignature': return ok({ sig: 'e2e' });
    case 'trInstallTextStyles': return ok({ copied: 0, skipped: 3, dir: '' });
    case 'trGetSequenceInfo': return ok({ name: 'E2E', sequenceID: 'e2e', width: 1080, height: 1920, fps: 30,
      zeroPointSec: 0, endSec: wavSn, durationSec: wavSn, videoTracks: 1, audioTracks: 1, inSec: 0, outSec: wavSn,
      hasInOut: false, audioList: ['A1|1|0'], videoList: ['V1|1'], projectPath: '', appVersion: '26.3', bridgeVersion: 'e2e' });
    case 'trSuggestSrtPath': return ok({ path: SRT, folder: CIKTI, ext: '.srt' });
    case 'trExportAudioAuto': {
      const hedef = JSON.parse(/\("((?:[^"\\]|\\.)*)"/.exec(script)[0].slice(1));
      fs.copyFileSync(WAV, hedef);
      return ok({ path: hedef, preset: 'e2e', bytes: fs.statSync(hedef).size, elapsedSec: 0.1, attempts: [] });
    }
    case 'trPlaceCaptions': return ok({ imported: true, itemName: 'e2e', usedFile: path.basename(SRT), attempts: ['OK e2e'], placed: true, seqFps: 30 });
    default: bilinmeyen.push(ad); return ok({});
  }
}

const hatalar = [];
const vc = new VirtualConsole();
vc.on('jsdomError', (e) => { if (!/Not implemented/.test(e.message)) hatalar.push(e.detail ? String(e.detail.stack || e.detail) : e.message); });
vc.on('error', (...a) => hatalar.push(a.map(String).join(' ')));
process.on('unhandledRejection', (e) => hatalar.push('yakalanmamis: ' + (e && e.stack || e)));

(async () => {
  const dom = await JSDOM.fromFile(path.join(EXT, 'index.html'), {
    runScripts: 'dangerously', resources: 'usable', pretendToBeVisual: true, virtualConsole: vc,
    beforeParse(w) {
      w.require = require;
      w.process = process;
      w.Buffer = Buffer;
      w.__adobe_cep__ = {
        evalScript: (s, cb) => setTimeout(() => cb(kopru(s)), 0),
        getSystemPath: () => pathToFileURL(EXT).href,
        getHostEnvironment: () => JSON.stringify({ appName: 'PPRO', appVersion: '26.3.0' })
      };
    }
  });
  const w = dom.window, $ = (id) => w.document.getElementById(id);
  await new Promise((r) => w.addEventListener('load', r));
  await new Promise((r) => setTimeout(r, 1500));

  const kilitli = w.document.querySelectorAll('.tab.kilitli').length;
  console.log('panel acildi  surum:', $('ver').textContent, ' sekans:', $('seqName').textContent, ' kilitli sekme:', kilitli);
  console.log('ortam: node', $('envNode').textContent, '| cekirdek', $('envCore').textContent, '|', $('envPro').textContent);

  w.document.querySelector('[data-dil="' + DIL + '"]').click();
  const t0 = Date.now();
  $('btnRun').click();
  // Dugme calisirken kapali; yeniden acilinca is bitmistir (basarili ya da degil)
  while ($('btnRun').disabled) await new Promise((r) => setTimeout(r, 500));

  const gunluk = $('runOut').textContent;
  console.log('--- panel gunlugu\n' + gunluk.trim());
  const srt = fs.existsSync(SRT) ? fs.readFileSync(SRT, 'utf8').replace(/^\uFEFF/, '') : '';
  console.log('--- SRT (' + ((Date.now() - t0) / 1000).toFixed(0) + ' sn)\n' + srt.trim());

  if ($('runOut').querySelector('.err')) hatalar.push('panel hata yazdi: ' + $('runOut').querySelector('.err').textContent);
  if (!/-->/.test(srt)) hatalar.push('SRT uretilmedi');
  if (/şüpheli segment atıldı/.test(gunluk)) hatalar.push('temiz konusmadan cumle atildi');
  if (!cagrilar.includes('trPlaceCaptions')) hatalar.push('altyazi sekansa gonderilmedi');
  if (!w.document.querySelectorAll('#subsList .sub').length) hatalar.push('altyazi listesi bos');
  if (kilitli !== 10) hatalar.push('kilitli sekme 10 olmaliydi: ' + kilitli);
  if (bilinmeyen.length) hatalar.push('beklenmeyen kopru cagrisi: ' + bilinmeyen.join(', '));

  console.log(hatalar.length ? '\nBASARISIZ\n  ' + hatalar.join('\n  ') : '\nE2E GECTI (' + DIL + ')');
  process.exit(hatalar.length ? 1 : 0);
})().catch((e) => { console.error('BASARISIZ', e); process.exit(1); });
