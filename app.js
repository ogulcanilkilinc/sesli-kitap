"use strict";
const $ = s => document.querySelector(s);
const kacis = s => String(s).replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]));
const oku = (k, v = null) => { try { return JSON.parse(localStorage.getItem(k)) ?? v; } catch { return v; } };
const yaz = (k, v) => localStorage.setItem(k, JSON.stringify(v));
const zaman = sn => {
  sn = Math.max(0, Math.floor(sn || 0));
  const s = Math.floor(sn / 3600), d = Math.floor(sn % 3600 / 60), n = sn % 60;
  return (s ? s + ":" + String(d).padStart(2, "0") : d) + ":" + String(n).padStart(2, "0");
};
const sureYaz = sn => { const d = Math.round(sn / 60); return d >= 60 ? `${Math.floor(d / 60)} sa ${d % 60} dk` : `${d} dk`; };
const durum = m => { $("#durum").textContent = m; };

/* ---------- Telefondaki dosyalar (IndexedDB) ---------- */
const vt = new Promise((tamam, hata) => {
  const r = indexedDB.open("sesli-kitap", 1);
  r.onupgradeneeded = () => r.result.createObjectStore("dosya");
  r.onsuccess = () => tamam(r.result);
  r.onerror = () => hata(r.error);
});
async function depo(kip, is) {
  const db = await vt;
  return new Promise((tamam, hata) => {
    const islem = db.transaction("dosya", kip), sonuc = is(islem.objectStore("dosya"));
    islem.oncomplete = () => tamam(sonuc.result);
    islem.onerror = islem.onabort = () => hata(islem.error);
  });
}
const dosyaAl = k => depo("readonly", d => d.get(k));
const dosyaKoy = (k, v) => depo("readwrite", d => d.put(v, k));
const dosyaSil = k => depo("readwrite", d => d.delete(k));
const anahtarlar = () => depo("readonly", d => d.getAllKeys());

/* ---------- Bulut ---------- */
let oturum = oku("oturum");

async function oturumAl(tur, govde) {
  const r = await fetch(`${AYAR.url}/auth/v1/token?grant_type=${tur}`, {
    method: "POST", headers: { apikey: AYAR.anahtar, "Content-Type": "application/json" }, body: JSON.stringify(govde),
  });
  const j = await r.json();
  if (!r.ok) throw Object.assign(new Error(j.error_description || j.msg || "Giriş yapılamadı"), { durum: r.status });
  oturum = { erisim: j.access_token, yenileme: j.refresh_token, bitis: Date.now() + (j.expires_in - 60) * 1000, kim: j.user.id };
  yaz("oturum", oturum);
}
let yenileniyor = null;
async function bulut(yol, secenek = {}) {
  if (Date.now() > oturum.bitis) {
    yenileniyor ??= oturumAl("refresh_token", { refresh_token: oturum.yenileme }).finally(() => { yenileniyor = null; });
    await yenileniyor;
  }
  const r = await fetch(AYAR.url + yol, {
    ...secenek,
    headers: { apikey: AYAR.anahtar, Authorization: `Bearer ${oturum.erisim}`, "Content-Type": "application/json", ...secenek.headers },
  });
  if (!r.ok) throw new Error(`Sunucu hatası (${r.status})`);
  return r;
}
const depoYolu = (k, dosya) => `${oturum.kim}/${k.id}/${dosya}`;
const buluttanSil = k => bulut("/storage/v1/object/kitaplar", {
  method: "DELETE", body: JSON.stringify({ prefixes: [...k.bolumler.map(b => depoYolu(k, b.dosya)), depoYolu(k, "kapak.jpg")] }),
});

/* ---------- Kitap listesi ve eşitleme ---------- */
let kitaplar = oku("kitaplar", []);
let bekleyen = oku("bekleyen", {});  // internet gelince gönderilecek liste/konum değişiklikleri
let sekme = oku("sekme", "sirada");
let telefonda = new Set();

function degistir(k, alanlar) {
  Object.assign(k, alanlar);
  if (!k.yerel) bekleyen[k.id] = { ...bekleyen[k.id], ...alanlar };
  yaz("kitaplar", kitaplar); yaz("bekleyen", bekleyen);
}
async function bekleyenleriGonder() {
  for (const [id, alanlar] of Object.entries(bekleyen)) {
    await bulut(`/rest/v1/kitaplar?id=eq.${id}`, { method: "PATCH", body: JSON.stringify(alanlar) });
    if (JSON.stringify(bekleyen[id]) === JSON.stringify(alanlar)) delete bekleyen[id];
    yaz("bekleyen", bekleyen);
  }
}
const indirildi = k => k.bolumler.every(b => telefonda.has(`${k.id}/${b.dosya}`));

async function indir(k) {
  const bosYer = await navigator.storage?.estimate?.();
  if (bosYer && bosYer.quota - bosYer.usage < k.boyut * 1.1) throw new Error("Telefonda yeterli yer yok");
  let n = 0;
  for (const b of k.bolumler) {
    durum(`“${k.ad}” indiriliyor: ${++n}/${k.bolumler.length}`);
    const anahtar = `${k.id}/${b.dosya}`;
    if (telefonda.has(anahtar) && (await dosyaAl(anahtar))?.size === b.boyut) continue;  // zaten indi
    const veri = await (await bulut(`/storage/v1/object/authenticated/kitaplar/${depoYolu(k, b.dosya)}`)).blob();
    if (b.boyut && veri.size !== b.boyut) throw new Error("Dosya eksik indi, tekrar denenecek");
    await dosyaKoy(anahtar, veri);
    telefonda.add(anahtar);
  }
  try {
    await dosyaKoy(`${k.id}/kapak.jpg`, await (await bulut(`/storage/v1/object/authenticated/kitaplar/${depoYolu(k, "kapak.jpg")}`)).blob());
  } catch { /* kapak olmayabilir */ }
  // Hepsi telefonda: buluttaki kopya artık gereksiz (ücretsiz alan dolmasın).
  await buluttanSil(k);
  await bulut(`/rest/v1/kitaplar?id=eq.${k.id}`, { method: "PATCH", body: JSON.stringify({ bulutta: false }) });
  k.bulutta = false;
}

let esitleniyor = false;
async function esitle() {
  if (!oturum || esitleniyor) return;
  if (!navigator.onLine) return durum("İnternet yok; telefondaki kitaplar dinlenebilir.");
  esitleniyor = true;
  try {
    durum("Kitaplık güncelleniyor…");
    await bekleyenleriGonder();
    const gelen = await (await bulut("/rest/v1/kitaplar?select=*&order=eklenme.desc")).json();
    kitaplar = [...kitaplar.filter(k => k.yerel),
      ...gelen.filter(k => k.bolumler.length).map(k => ({ ...k, ...bekleyen[k.id] }))];
    yaz("kitaplar", kitaplar);
    ciz();
    telefonda = new Set(await anahtarlar());
    const hatalar = [];
    for (const k of kitaplar.filter(k => k.bulutta)) {
      try { await indir(k); }
      catch (e) { hatalar.push(`“${k.ad}” indirilemedi: ${e.message}`); }
      yaz("kitaplar", kitaplar);
      ciz();
    }
    durum(hatalar.join(" · "));
  } catch (e) {
    if (e.durum === 400 || e.durum === 401) return cikisYap();
    durum("Güncellenemedi: " + e.message);
  } finally {
    esitleniyor = false;
  }
}

/* ---------- Dosyadan ekleme (bulut gerektirmez) ---------- */
// Bilgisayarın ürettiği sıkıştırmasız zip: her dosyanın yerini merkez dizinden bulup dilimler.
async function zipOku(dosya) {
  const son = new DataView(await dosya.slice(-65557).arrayBuffer());
  let i = son.byteLength - 22;
  while (i >= 0 && son.getUint32(i, true) !== 0x06054b50) i--;
  if (i < 0) throw new Error("Bu dosya bir sesli kitap dosyası değil");
  const adet = son.getUint16(i + 10, true), boy = son.getUint32(i + 12, true), bas = son.getUint32(i + 16, true);
  const dizin = new DataView(await dosya.slice(bas, bas + boy).arrayBuffer());
  const icerik = {};
  for (let n = 0, p = 0; n < adet; n++) {
    const sikistirma = dizin.getUint16(p + 10, true), uzunluk = dizin.getUint32(p + 20, true);
    const adBoyu = dizin.getUint16(p + 28, true), ek = dizin.getUint16(p + 30, true), not = dizin.getUint16(p + 32, true);
    const yerel = dizin.getUint32(p + 42, true);
    const ad = new TextDecoder().decode(new Uint8Array(dizin.buffer, p + 46, adBoyu));
    if (sikistirma) throw new Error("Dosya sıkıştırılmış; bilgisayardaki uygulamanın ürettiği dosyayı seçin");
    const baslik = new DataView(await dosya.slice(yerel, yerel + 30).arrayBuffer());
    const veri = yerel + 30 + baslik.getUint16(26, true) + baslik.getUint16(28, true);
    icerik[ad] = dosya.slice(veri, veri + uzunluk);
    p += 46 + adBoyu + ek + not;
  }
  return icerik;
}
async function dosyadanEkle(dosya) {
  try {
    durum("Kitap ekleniyor…");
    const icerik = await zipOku(dosya);
    if (!icerik["kitap.json"]) throw new Error("Bu dosya bir sesli kitap dosyası değil");
    const bilgi = JSON.parse(await icerik["kitap.json"].text());
    if (kitaplar.some(k => k.yerel && k.ad === bilgi.ad && k.boyut === bilgi.boyut)) return durum("Bu kitap zaten ekli.");
    const k = { ...bilgi, id: "yerel-" + Date.now(), yerel: true, liste: "sirada", konum: null };
    let n = 0;
    for (const b of k.bolumler) {
      if (!icerik[b.dosya]) throw new Error("Dosya eksik ya da bozuk");
      durum(`“${k.ad}” ekleniyor: ${++n}/${k.bolumler.length}`);
      await dosyaKoy(`${k.id}/${b.dosya}`, icerik[b.dosya]);
    }
    if (icerik["kapak.jpg"]) await dosyaKoy(`${k.id}/kapak.jpg`, new Blob([icerik["kapak.jpg"]], { type: "image/jpeg" }));
    kitaplar.unshift(k); yaz("kitaplar", kitaplar);
    sekme = "sirada"; yaz("sekme", sekme);
    await ciz(); durum("");
  } catch (e) { durum("Eklenemedi: " + e.message); }
}
$("#ekle").onclick = () => $("#ekle-dosya").click();
$("#ekle-dosya").onchange = async e => {
  const [dosya] = e.target.files; if (dosya) await dosyadanEkle(dosya);
  e.target.value = "";
};

/* ---------- Kitaplık ekranı ---------- */
const kapaklar = {};
async function ciz() {
  telefonda = new Set(await anahtarlar());
  document.querySelectorAll("#sekmeler button").forEach(b => {
    const n = kitaplar.filter(k => k.liste === b.dataset.liste).length;
    b.textContent = { dinliyorum: "Dinliyorum", sirada: "Sıradakiler", okundu: "Okuduklarım" }[b.dataset.liste] + (n ? ` (${n})` : "");
    b.setAttribute("aria-pressed", b.dataset.liste === sekme);
  });
  const secili = kitaplar.filter(k => k.liste === sekme);
  for (const k of secili) {
    const veri = !kapaklar[k.id] && telefonda.has(`${k.id}/kapak.jpg`) && await dosyaAl(`${k.id}/kapak.jpg`);
    if (veri) kapaklar[k.id] = URL.createObjectURL(veri);
  }
  $("#liste").innerHTML = secili.map(k => {
    const var_ = indirildi(k);
    const not = var_ ? "Telefonda hazır" : k.bulutta ? "İndirilmeyi bekliyor" : "Bu telefonda yok, bilgisayardan yeniden gönderin";
    const tasi = (liste, yazi) => k.liste === liste ? "" : `<button data-tasi="${liste}">${yazi}</button>`;
    return `<article class="kitap" data-id="${k.id}">
      ${kapaklar[k.id] ? `<img src="${kapaklar[k.id]}" alt="">` : `<div class="kapak-bos"></div>`}
      <div><h3>${kacis(k.ad)}</h3><div class="soluk">${sureYaz(k.sure)} · ${k.bolumler.length} bölüm<br>${not}</div></div>
      <div class="dugmeler">
        ${var_ ? `<button class="ana" data-dinle>${k.konum ? "Devam et" : "Dinle"}</button>` : ""}
        ${tasi("sirada", "Sıraya al")}${tasi("okundu", "Okudum")}
        <button data-sil>Sil</button>
      </div></article>`;
  }).join("") || `<p class="soluk">Bu listede kitap yok.</p>`;
}
$("#sekmeler").onclick = e => {
  const b = e.target.closest("button"); if (!b) return;
  sekme = b.dataset.liste; yaz("sekme", sekme); ciz();
};
$("#liste").onclick = async e => {
  const b = e.target.closest("button"); if (!b) return;
  const k = kitaplar.find(x => x.id === b.closest(".kitap").dataset.id);
  if ("dinle" in b.dataset) return ac(k);
  if (b.dataset.tasi) {
    degistir(k, b.dataset.tasi === "sirada" ? { liste: "sirada" } : { liste: "okundu", konum: null });
    ciz(); return bekleyenleriGonder().catch(() => {});
  }
  if ("sil" in b.dataset && confirm(`“${k.ad}” kitaplığınızdan silinsin mi? Telefondaki ses dosyaları da silinir.`)) {
    if (!k.yerel) {
      if (!navigator.onLine) return durum("Silmek için internet gerekiyor.");
      try {
        await buluttanSil(k);
        await bulut(`/rest/v1/kitaplar?id=eq.${k.id}`, { method: "DELETE" });
      } catch (hata) { return durum("Silinemedi: " + hata.message); }
    }
    if (calan?.id === k.id) durdurKapat();
    for (const a of await anahtarlar()) if (a.startsWith(k.id + "/")) await dosyaSil(a);
    kitaplar = kitaplar.filter(x => x !== k); delete bekleyen[k.id];
    yaz("kitaplar", kitaplar); yaz("bekleyen", bekleyen); ciz();
  }
};

/* ---------- Oynatıcı ---------- */
const ses = $("#ses");
let calan = null, sira = 0, sonKayit = 0, uykuBitis = 0, adresler = {};
let hiz = oku("hiz", 1);

async function adres(i) {
  const b = calan.bolumler[i];
  if (!b) return null;
  if (!adresler[i]) {
    const veri = await dosyaAl(`${calan.id}/${b.dosya}`);
    adresler[i] = URL.createObjectURL(new Blob([veri], { type: "audio/mpeg" }));
  }
  return adresler[i];
}
function bolumYukle(i, t, baslat) {
  sira = i;
  ses.src = adresler[i];
  ses.playbackRate = ses.defaultPlaybackRate = hiz;
  ses.onloadedmetadata = () => { ses.currentTime = t; if (baslat) ses.play(); };
  const b = calan.bolumler[i];
  $("#o-bolum").textContent = $("#mini-bolum").textContent = b.baslik;
  document.querySelectorAll("#bolumler button").forEach((x, j) => x.classList.toggle("simdi", j === i));
  if ("mediaSession" in navigator)
    navigator.mediaSession.metadata = new MediaMetadata({ title: b.baslik, album: calan.ad, artist: calan.ad,
      artwork: [{ src: kapaklar[calan.id] || "ikon-512.png" }] });
  adres(i + 1);  // sonraki bölümü önceden hazırla: ekran kapalıyken geçiş gecikmesin
}
async function git(i, t = 0, baslat = true) {
  if (i < 0 || i >= calan.bolumler.length) return;
  await adres(i);
  bolumYukle(i, t, baslat);
  kaydet({ bolum: i, t });
}
function kaydet(konum) {
  if (calan) degistir(calan, { konum: konum ?? { bolum: sira, t: Math.floor(ses.currentTime) } });
}
async function ac(k) {
  if (calan?.id !== k.id) {
    durdurKapat();
    calan = k;
    const bas = k.konum && k.bolumler[k.konum.bolum] ? k.konum : { bolum: 0, t: 0 };
    $("#o-ad").textContent = $("#mini-ad").textContent = k.ad;
    $("#bolumler").innerHTML = k.bolumler.map((b, i) => `<button data-i="${i}">${kacis(b.baslik)}</button>`).join("");
    await adres(bas.bolum);
    bolumYukle(bas.bolum, bas.t, true);
  } else ses.play();
  if (k.liste !== "dinliyorum") degistir(k, { liste: "dinliyorum" });
  sekme = "dinliyorum"; ciz();
  $("#oynatici").hidden = false; $("#mini").hidden = false;
}
function durdurKapat() {
  if (calan) { kaydet(); ses.pause(); ses.removeAttribute("src"); }
  Object.values(adresler).forEach(URL.revokeObjectURL);
  adresler = {}; calan = null; uykuKapat();
  $("#oynatici").hidden = true; $("#mini").hidden = true;
}
const oynatDurdur = () => ses.paused ? ses.play() : ses.pause();
const atla = sn => { ses.currentTime = Math.min(Math.max(0, ses.currentTime + sn), ses.duration || 0); };
const uykuKapat = () => { uykuBitis = 0; $("#uyku").value = ""; $("#uyku-kalan").textContent = ""; };

ses.onplay = () => { $("#oynat").textContent = $("#mini-oynat").textContent = "Duraklat"; };
ses.onpause = () => {
  $("#oynat").textContent = $("#mini-oynat").textContent = "Oynat";
  if (calan && ses.currentTime) { kaydet(); bekleyenleriGonder().catch(() => {}); }
};
ses.ontimeupdate = () => {
  if (!calan) return;
  $("#cubuk").max = ses.duration || 1; $("#cubuk").value = ses.currentTime;
  $("#o-gecen").textContent = zaman(ses.currentTime); $("#o-toplam").textContent = zaman(ses.duration);
  if (uykuBitis) {
    const kalan = (uykuBitis - Date.now()) / 1000;
    if (kalan <= 0) { uykuKapat(); ses.pause(); return; }
    $("#uyku-kalan").textContent = `(${zaman(kalan)})`;
  }
  if (!ses.paused && Date.now() - sonKayit > 5000) { sonKayit = Date.now(); kaydet(); }
};
ses.onended = () => {
  const sonraki = sira + 1;
  if (sonraki >= calan.bolumler.length) {  // kitap bitti
    degistir(calan, { liste: "okundu", konum: null });
    calan = null; durdurKapat();
    sekme = "okundu"; ciz(); bekleyenleriGonder().catch(() => {});
    return;
  }
  const dur = $("#uyku").value === "bolum";
  if (dur) uykuKapat();
  if (adresler[sonraki]) { bolumYukle(sonraki, 0, !dur); kaydet({ bolum: sonraki, t: 0 }); }
  else git(sonraki, 0, !dur);
};

$("#oynat").onclick = $("#mini-oynat").onclick = oynatDurdur;
$("#geri").onclick = () => atla(-15);
$("#ileri").onclick = () => atla(15);
$("#onceki").onclick = () => git(sira - 1);
$("#sonraki").onclick = () => git(sira + 1);
$("#cubuk").oninput = () => { ses.currentTime = +$("#cubuk").value; };
$("#bolumler").onclick = e => { const b = e.target.closest("button"); if (b) git(+b.dataset.i); };
$("#hiz").value = String(hiz);
$("#hiz").onchange = () => { hiz = +$("#hiz").value; ses.playbackRate = ses.defaultPlaybackRate = hiz; yaz("hiz", hiz); };
$("#uyku").onchange = () => {
  const d = +$("#uyku").value;
  uykuBitis = d ? Date.now() + d * 60000 : 0;
  $("#uyku-kalan").textContent = uykuBitis ? `(${d}:00)` : "";
};
$("#kapat").onclick = () => { $("#oynatici").hidden = true; ciz(); };
$("#mini div").onclick = () => { $("#oynatici").hidden = false; };

if ("mediaSession" in navigator) {
  const m = navigator.mediaSession;
  const bagla = (ad, f) => { try { m.setActionHandler(ad, f); } catch { /* desteklenmiyor */ } };
  bagla("play", () => ses.play());
  bagla("pause", () => ses.pause());
  bagla("seekbackward", () => atla(-15));
  bagla("seekforward", () => atla(15));
  bagla("previoustrack", () => calan && git(sira - 1));
  bagla("nexttrack", () => calan && git(sira + 1));
}

/* ---------- Giriş ve açılış ---------- */
function goster() {
  $("#giris").hidden = !!oturum;
  $("#hesap").hidden = !oturum;
}
function cikisYap() {
  durdurKapat();
  oturum = null; localStorage.removeItem("oturum");
  durum(""); goster();
}
$("#giris-form").onsubmit = async e => {
  e.preventDefault();
  $("#giris-hata").textContent = "";
  try {
    await oturumAl("password", { email: $("#eposta").value.trim(), password: $("#sifre").value });
    $("#sifre").value = "";
    goster(); await ciz(); esitle();
  } catch (hata) { $("#giris-hata").textContent = hata.message; }
};
$("#cikis").onclick = () => confirm("Çıkış yapılsın mı? İndirilen kitaplar telefonda kalır.") && cikisYap();
$("#yenile").onclick = esitle;
addEventListener("online", esitle);
document.addEventListener("visibilitychange", () => { if (!document.hidden) esitle(); });
addEventListener("pagehide", () => { if (calan && ses.currentTime) kaydet(); });

navigator.storage?.persist?.();
if ("serviceWorker" in navigator) navigator.serviceWorker.register("sw.js");
goster();
ciz().then(esitle);
