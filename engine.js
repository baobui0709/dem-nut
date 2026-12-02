/* engine.js — Lõi xử lý ảnh cho "Đếm nút". JS thuần, chạy hoàn toàn trong trình duyệt, không cần máy chủ.
 *
 * Quy trình ảnh tĩnh:
 *   stack()      gộp nhiều khung hình (căn chỉnh) để giảm nhiễu khi thiếu sáng
 *   prepare()    đo độ sáng + mức nhiễu thật của ảnh, chuẩn hoá phơi sáng, khử nhiễu (màu mạnh hơn sáng)
 *   segment()    ước lượng nền theo vùng (loại trừ vật thể, lặp), tính điểm "khác nền" có tính tới bóng đổ,
 *                chọn ngưỡng từ MỨC NHIỄU THỰC ĐO của nền (không dùng hằng số cố định)
 *   count()      tách cụm nút dính bằng bản đồ khoảng cách + đếm theo kích thước mẫu
 */
(function (root) {
'use strict';
const E = {};
const clamp = (v, a, b) => (v < a ? a : v > b ? b : v);

/* ---------------------------------------------------------------- tiện ích */

// ImageData (Uint8) -> {w,h,f:Float32Array RGB xen kẽ}
function toFloat(img) {
  if (img.f) return img;
  const w = img.width, h = img.height, n = w * h, d = img.data, f = new Float32Array(3 * n);
  for (let i = 0, j = 0, p = 0; i < n; i++, p += 4) { f[j++] = d[p]; f[j++] = d[p + 1]; f[j++] = d[p + 2]; }
  return { w, h, f };
}

// Thu nhỏ bằng trung bình vùng (dùng cho ảnh lớn và cho kiểm thử). Trả về ImageData giả.
E.downscale = function (img, W) {
  const sw = img.width, sh = img.height;
  if (sw <= W) return img;
  const s = sw / W, dw = W, dh = Math.max(1, Math.round(sh / s)), sy = sh / dh, out = new Uint8ClampedArray(dw * dh * 4), d = img.data;
  for (let y = 0; y < dh; y++) {
    const y0 = Math.floor(y * sy), y1 = Math.max(y0 + 1, Math.min(sh, Math.floor((y + 1) * sy)));
    for (let x = 0; x < dw; x++) {
      const x0 = Math.floor(x * s), x1 = Math.max(x0 + 1, Math.min(sw, Math.floor((x + 1) * s)));
      let r = 0, g = 0, b = 0, c = 0;
      for (let yy = y0; yy < y1; yy++) for (let xx = x0, p = 4 * (yy * sw + x0); xx < x1; xx++, p += 4) { r += d[p]; g += d[p + 1]; b += d[p + 2]; c++; }
      const o = 4 * (y * dw + x); out[o] = r / c; out[o + 1] = g / c; out[o + 2] = b / c; out[o + 3] = 255;
    }
  }
  return { width: dw, height: dh, data: out };
};

// Làm mờ Gauss tách trục trên mảng xen kẽ `ch` kênh
function gauss(src, w, h, sigma, ch) {
  if (sigma < 0.35) return src.slice();
  const r = Math.max(1, Math.ceil(sigma * 2.6)), k = new Float32Array(2 * r + 1);
  let s = 0; for (let i = -r; i <= r; i++) { k[i + r] = Math.exp(-i * i / (2 * sigma * sigma)); s += k[i + r]; }
  for (let i = 0; i < k.length; i++) k[i] /= s;
  const tmp = new Float32Array(src.length), out = new Float32Array(src.length);
  for (let y = 0; y < h; y++) {
    const row = y * w;
    for (let x = 0; x < w; x++) {
      for (let c = 0; c < ch; c++) {
        let a = 0;
        for (let i = -r; i <= r; i++) { const xx = x + i < 0 ? 0 : x + i >= w ? w - 1 : x + i; a += k[i + r] * src[(row + xx) * ch + c]; }
        tmp[(row + x) * ch + c] = a;
      }
    }
  }
  for (let y = 0; y < h; y++) {
    for (let x = 0; x < w; x++) {
      for (let c = 0; c < ch; c++) {
        let a = 0;
        for (let i = -r; i <= r; i++) { const yy = y + i < 0 ? 0 : y + i >= h ? h - 1 : y + i; a += k[i + r] * tmp[(yy * w + x) * ch + c]; }
        out[(y * w + x) * ch + c] = a;
      }
    }
  }
  return out;
}

function box3(D, w, h) {
  const o = new Float32Array(D.length);
  for (let y = 1; y < h - 1; y++) for (let x = 1; x < w - 1; x++) {
    const p = y * w + x;
    o[p] = (D[p - w - 1] + D[p - w] + D[p - w + 1] + D[p - 1] + D[p] + D[p + 1] + D[p + w - 1] + D[p + w] + D[p + w + 1]) / 9;
  }
  // viền: chép lại
  for (let x = 0; x < w; x++) { o[x] = D[x]; o[(h - 1) * w + x] = D[(h - 1) * w + x]; }
  for (let y = 0; y < h; y++) { o[y * w] = D[y * w]; o[y * w + w - 1] = D[y * w + w - 1]; }
  return o;
}

// Phân vị của mảng (lấy mẫu thưa cho nhanh)
function quantiles(a, qs, step) {
  step = step || 1; const m = Math.ceil(a.length / step), t = new Float32Array(m);
  for (let i = 0, j = 0; i < a.length; i += step) t[j++] = a[i];
  t.sort(); return qs.map(q => t[Math.min(m - 1, Math.max(0, Math.floor(q * (m - 1))))]);
}

// Độ lệch chuẩn nhiễu (Immerkaer, dùng trung vị nên ít bị ảnh hưởng bởi cạnh/vật thể)
function noiseSigma(Y, w, h) {
  const bins = new Uint32Array(1024); let c = 0;
  for (let y = 1; y < h - 1; y += 2) for (let x = 1; x < w - 1; x += 2) {
    const p = y * w + x;
    const v = Math.abs(4 * Y[p] - 2 * (Y[p - 1] + Y[p + 1] + Y[p - w] + Y[p + w]) + (Y[p - w - 1] + Y[p - w + 1] + Y[p + w - 1] + Y[p + w + 1]));
    bins[Math.min(1023, (v * 2) | 0)]++; c++;
  }
  let a = 0, k = 0; for (; k < 1024 && a < c / 2; k++) a += bins[k];
  return (k / 2) / 0.6745 / 6;
}

/* --------------------------------------------------- gộp khung hình (stack) */
// frames: mảng ImageData-like cùng kích thước. Trả về {w,h,f,used,total}. Căn chỉnh dịch tịnh số nguyên.
E.stack = function (frames) {
  const F0 = frames[0], w = F0.width, h = F0.height, n = w * h;
  if (frames.length < 2) { const t = toFloat(F0); return { w, h, f: t.f, used: 1, total: 1 }; }
  const ds = 4, dw = Math.floor(w / ds), dh = Math.floor(h / ds);
  const small = fr => { const o = new Float32Array(dw * dh), d = fr.data;
    for (let y = 0; y < dh; y++) for (let x = 0; x < dw; x++) { let s = 0;
      for (let j = 0; j < ds; j++) for (let i = 0, p = 4 * ((y * ds + j) * w + x * ds); i < ds; i++, p += 4) s += d[p] * .299 + d[p + 1] * .587 + d[p + 2] * .114;
      o[y * dw + x] = s / (ds * ds); }
    return o; };
  const sad = (a, b, dx, dy, W2, H2, step) => { let s = 0, c = 0; const m = 3 + Math.max(Math.abs(dx), Math.abs(dy));
    for (let y = m; y < H2 - m; y += step) for (let x = m; x < W2 - m; x += step) { s += Math.abs(a[y * W2 + x] - b[(y + dy) * W2 + x + dx]); c++; }
    return s / Math.max(1, c); };
  const ref = small(F0), acc = new Float32Array(3 * n), cnt = new Uint8Array(n);
  const add = (fr, dx, dy) => { const d = fr.data;
    for (let y = 0; y < h; y++) { const yy = y + dy; if (yy < 0 || yy >= h) continue;
      for (let x = 0; x < w; x++) { const xx = x + dx; if (xx < 0 || xx >= w) continue;
        const p = 4 * (yy * w + xx), i = y * w + x; acc[3 * i] += d[p]; acc[3 * i + 1] += d[p + 1]; acc[3 * i + 2] += d[p + 2]; cnt[i]++; } } };
  add(F0, 0, 0); let used = 1;
  // ngưỡng loại khung: so với sai khác thấp nhất giữa các khung
  const info = [];
  for (let k = 1; k < frames.length; k++) {
    const cur = small(frames[k]); let best = 1e9, bx = 0, by = 0;
    for (let dy = -4; dy <= 4; dy++) for (let dx = -4; dx <= 4; dx++) { const s = sad(ref, cur, dx, dy, dw, dh, 1); if (s < best) { best = s; bx = dx; by = dy; } }
    // tinh chỉnh ở độ phân giải đủ
    let fb = 1e9, fx = bx * ds, fy = by * ds; const g0 = fr => { const o = new Float32Array(n), d = fr.data; for (let i = 0, p = 0; i < n; i++, p += 4) o[i] = d[p] * .299 + d[p + 1] * .587 + d[p + 2] * .114; return o; };
    const A = g0(F0), Bf = g0(frames[k]);
    for (let dy = by * ds - 3; dy <= by * ds + 3; dy++) for (let dx = bx * ds - 3; dx <= bx * ds + 3; dx++) { const s = sad(A, Bf, dx, dy, w, h, 3); if (s < fb) { fb = s; fx = dx; fy = dy; } }
    info.push({ k, best, fx, fy });
  }
  const bs = info.map(i => i.best).sort((a, b) => a - b), med = bs[bs.length >> 1];
  for (const i of info) { if (i.best <= Math.max(2.5 * med, med + 6)) { add(frames[i.k], i.fx, i.fy); used++; } }
  const f = new Float32Array(3 * n);
  for (let i = 0; i < n; i++) { const c = cnt[i] || 1; f[3 * i] = acc[3 * i] / c; f[3 * i + 1] = acc[3 * i + 1] / c; f[3 * i + 2] = acc[3 * i + 2] / c; }
  return { w, h, f, used, total: frames.length };
};

/* ------------------------------------------------------------- chuẩn bị ảnh */
// Trả về {w,h,f (đã chuẩn hoá+khử nhiễu), stats}
E.prepare = function (src) {
  const F = toFloat(src), w = F.w, h = F.h, n = w * h, f = F.f === src.f ? F.f.slice() : F.f;
  const Y = new Float32Array(n);
  for (let i = 0, j = 0; i < n; i++, j += 3) Y[i] = .299 * f[j] + .587 * f[j + 1] + .114 * f[j + 2];
  const noise = noiseSigma(Y, w, h);
  const [p5, p50, p90, p99] = quantiles(Y, [.05, .5, .9, .99], 5);
  // nâng phơi sáng khi tối (thang đo tương đối, nên không làm sai lệch kết quả)
  const gain = p50 < 125 ? clamp(125 / Math.max(p50, 4), 1, 5) : 1;
  if (gain !== 1) for (let i = 0; i < f.length; i++) f[i] *= gain;
  const nG = noise * gain;
  // khử nhiễu: màu mạnh hơn độ sáng (mắt/máy ảnh gây nhiễu màu lốm đốm khi thiếu sáng)
  const sy = clamp(0.55 + nG / 9, 0.8, 2.6), sc = clamp(1.2 + nG / 4, 1.6, 4.5);
  const Yg = new Float32Array(n), C = new Float32Array(2 * n);
  for (let i = 0, j = 0; i < n; i++, j += 3) { const y = .299 * f[j] + .587 * f[j + 1] + .114 * f[j + 2]; Yg[i] = y; C[2 * i] = f[j] - y; C[2 * i + 1] = f[j + 2] - y; }
  const Ys = gauss(Yg, w, h, sy, 1), Cs = gauss(C, w, h, sc, 2), out = new Float32Array(3 * n);
  for (let i = 0, j = 0; i < n; i++, j += 3) { const y = Ys[i], cr = Cs[2 * i], cb = Cs[2 * i + 1];
    out[j] = y + cr; out[j + 2] = y + cb; out[j + 1] = y - (.299 * cr + .114 * cb) / .587; }
  return { w, h, f: out, stats: { noise, noiseG: nG, p5, p50, p90, p99, gain, sy, sc } };
};

/* -------------------------------------------------------------------- nền */
const NB = 64;
// Hồi quy bình phương nhỏ nhất có trọng số cho mặt bậc 2 trên lưới ô (ổn định, 6 ẩn số)
function solveLS(A, y, n) { // A: n x n (mảng phẳng), y: n ; Gauss có chọn trụ
  for (let i = 0; i < n; i++) A[i * n + i] += 1e-9;
  for (let c = 0; c < n; c++) { let p = c; for (let r = c + 1; r < n; r++) if (Math.abs(A[r * n + c]) > Math.abs(A[p * n + c])) p = r;
    if (p !== c) { for (let k = 0; k < n; k++) { const t = A[c * n + k]; A[c * n + k] = A[p * n + k]; A[p * n + k] = t; } const t = y[c]; y[c] = y[p]; y[p] = t; }
    const d = A[c * n + c] || 1e-12;
    for (let r = c + 1; r < n; r++) { const f = A[r * n + c] / d; if (!f) continue; for (let k = c; k < n; k++) A[r * n + k] -= f * A[c * n + k]; y[r] -= f * y[c]; } }
  const x = new Float64Array(n);
  for (let r = n - 1; r >= 0; r--) { let s = y[r]; for (let k = r + 1; k < n; k++) s -= A[r * n + k] * x[k]; x[r] = s / (A[r * n + r] || 1e-12); }
  return x;
}
function wfit(vals, wts, B, m) {
  const A = new Float64Array(36), y = new Float64Array(6);
  for (let i = 0; i < m; i++) { const wi = wts[i]; if (wi <= 0) continue; for (let a = 0; a < 6; a++) { y[a] += wi * B[i * 6 + a] * vals[i]; for (let b = 0; b < 6; b++) A[a * 6 + b] += wi * B[i * 6 + a] * B[i * 6 + b]; } }
  return solveLS(A, y, 6);
}
const evalFit = (p, B, i) => p[0] * B[i * 6] + p[1] * B[i * 6 + 1] + p[2] * B[i * 6 + 2] + p[3] * B[i * 6 + 3] + p[4] * B[i * 6 + 4] + p[5] * B[i * 6 + 5];

// Màu nền chung của cả ảnh: đỉnh của histogram sắc độ (r/s, g/s) + độ sáng
function globalBg(f, n) {
  const NQ = 40, hc = new Float32Array(NQ * NQ); let c = 0;
  for (let i = 0; i < n; i += 5) { const r = f[3 * i], g = f[3 * i + 1], b = f[3 * i + 2], s = r + g + b; if (s < 30) continue; hc[Math.min(NQ - 1, ((r / s) * NQ) | 0) * NQ + Math.min(NQ - 1, ((g / s) * NQ) | 0)]++; c++; }
  let bi = 0, bv = -1; for (let a = 1; a < NQ - 1; a++) for (let b = 1; b < NQ - 1; b++) { let v = 0; for (let j = -1; j <= 1; j++) for (let k = -1; k <= 1; k++) v += hc[(a + j) * NQ + b + k]; if (v > bv) { bv = v; bi = a * NQ + b; } }
  return { cr: ((bi / NQ | 0) + .5) / NQ, cg: ((bi % NQ) + .5) / NQ };
}

function estGrid(f, Y, w, h, cs, excl, gb, tol) {
  const gw = Math.ceil(w / cs), gh = Math.ceil(h / cs), m = gw * gh;
  const R = new Float32Array(m), G = new Float32Array(m), B = new Float32Array(m), wt = new Float32Array(m), L = new Float32Array(m), sup = new Float32Array(m);
  const Lo = new Float32Array(m), Hi = new Float32Array(m);
  const cnt = new Uint32Array(NB), sr = new Float64Array(NB), sg = new Float64Array(NB), sb = new Float64Array(NB);
  for (let cy = 0; cy < gh; cy++) for (let cx = 0; cx < gw; cx++) {
    const x1 = Math.min(w, (cx + 1) * cs), y1 = Math.min(h, (cy + 1) * cs); let tot = 0, a = 0, r = 0, g = 0, b = 0; const i0 = cy * gw + cx;
    cnt.fill(0); sr.fill(0); sg.fill(0); sb.fill(0);
    for (let y = cy * cs; y < y1; y += 2) for (let x = cx * cs; x < x1; x += 2) { const i = y * w + x; tot++;
      const pr = f[3 * i], pg = f[3 * i + 1], pb = f[3 * i + 2];
      if (excl) { if (excl[i]) continue; }
      else { const s = pr + pg + pb + 1e-6; if (Math.abs(pr / s - gb.cr) > tol || Math.abs(pg / s - gb.cg) > tol) continue; } // khác tông màu nền chung -> không bỏ phiếu
      const k = Math.min(NB - 1, (Y[i] / 8) | 0); cnt[k]++; sr[k] += pr; sg[k] += pg; sb[k] += pb; }
    let bk = 0, bv = -1; for (let k = 0; k < NB; k++) { const v = cnt[k] + .5 * ((k ? cnt[k - 1] : 0) + (k < NB - 1 ? cnt[k + 1] : 0)); if (v > bv) { bv = v; bk = k; } }
    if (!excl) { for (let k = Math.max(0, bk - 1); k <= Math.min(NB - 1, bk + 1); k++) { a += cnt[k]; r += sr[k]; g += sg[k]; b += sb[k]; } }
    else { for (let k = 0; k < NB; k++) { a += cnt[k]; r += sr[k]; g += sg[k]; b += sb[k]; } }
    // dải độ sáng của nền trong ô: phần khối lượng liền mạch quanh đỉnh (gồm cả vùng sáng + vùng bóng nếu ô nằm ở mép bóng)
    const pk = cnt[bk], thr = Math.max(2, 0.06 * pk); let kl = bk, kh = bk; while (kl > 0 && cnt[kl - 1] >= thr) kl--; while (kh < NB - 1 && cnt[kh + 1] >= thr) kh++;
    Lo[i0] = kl * 8; Hi[i0] = (kh + 1) * 8;
    if (a > 0 && tot) { R[i0] = r / a; G[i0] = g / a; B[i0] = b / a; L[i0] = .299 * R[i0] + .587 * G[i0] + .114 * B[i0]; sup[i0] = a / tot; wt[i0] = excl ? (sup[i0] > 0.15 ? 1 : 0) : Math.min(1, sup[i0] / 0.25); }
  }
  // mặt bậc 2 bền (Tukey) làm "chuẩn" ánh sáng nền; ô nào lệch nhiều (bị nút chiếm) bị thay bằng giá trị mặt cong
  const Bs = new Float32Array(m * 6);
  for (let cy = 0; cy < gh; cy++) for (let cx = 0; cx < gw; cx++) { const u = (cx + .5) / gw * 2 - 1, v = (cy + .5) / gh * 2 - 1, i = cy * gw + cx;
    Bs[i * 6] = 1; Bs[i * 6 + 1] = u; Bs[i * 6 + 2] = v; Bs[i * 6 + 3] = u * u; Bs[i * 6 + 4] = u * v; Bs[i * 6 + 5] = v * v; }
  let ww = new Float32Array(m), nz = 0; for (let i = 0; i < m; i++) { ww[i] = wt[i] > 0.3 ? wt[i] : 0; if (ww[i] > 0) nz++; }
  let par = null, scale = 1;
  if (nz >= 8) {
    for (let it = 0; it < 8; it++) {
      par = wfit(L, ww, Bs, m);
      const rs = []; for (let i = 0; i < m; i++) if (wt[i] > 0.3) rs.push(Math.abs(L[i] - evalFit(par, Bs, i)));
      rs.sort((p, q) => p - q); scale = Math.max(1.4826 * rs[rs.length >> 1], 0.03 * Math.max(1, evalFit(par, Bs, (m / 2) | 0)) + 1);
      for (let i = 0; i < m; i++) { if (wt[i] <= 0.3) { ww[i] = 0; continue; } const u = (L[i] - evalFit(par, Bs, i)) / (4.685 * scale); ww[i] = Math.abs(u) < 1 ? wt[i] * (1 - u * u) * (1 - u * u) : 0; }
    }
    const pr = wfit(R, ww, Bs, m), pg = wfit(G, ww, Bs, m), pb = wfit(B, ww, Bs, m);
    for (let i = 0; i < m; i++) { const inl = wt[i] > 0.3 && (sup[i] >= 0.6 || Math.abs(L[i] - evalFit(par, Bs, i)) < 2.5 * scale);
      if (!inl) { R[i] = evalFit(pr, Bs, i); G[i] = evalFit(pg, Bs, i); B[i] = evalFit(pb, Bs, i); const y = .299 * R[i] + .587 * G[i] + .114 * B[i]; Lo[i] = y; Hi[i] = y; } }
  } else { // quá ít ô tin cậy: dùng trung bình ô tin cậy
    let r = 0, g = 0, b = 0, c = 0; for (let i = 0; i < m; i++) if (wt[i] > 0) { r += R[i]; g += G[i]; b += B[i]; c++; }
    if (!c) { for (let i = 0; i < w * h; i += 7) { r += f[3 * i]; g += f[3 * i + 1]; b += f[3 * i + 2]; c++; } }
    for (let i = 0; i < m; i++) { R[i] = r / c; G[i] = g / c; B[i] = b / c; const y = .299 * R[i] + .587 * G[i] + .114 * B[i]; Lo[i] = y; Hi[i] = y; }
  }
  return { gw, gh, cs, R, G, B, Lo, Hi };
}

// Điểm "khác nền". Bóng đổ (tối đi cùng tông màu nền) được giảm trọng số; nền tối hơn nhiều (nút đen) thì tính đủ.
function scoreD(f, w, h, g, D, strict, X) {
  const { gw, gh, cs, R, G, B, Lo, Hi } = g;
  for (let y = 0; y < h; y++) {
    const fy = clamp((y + .5) / cs - .5, 0, gh - 1), y0 = fy | 0, y1 = Math.min(gh - 1, y0 + 1), ty = fy - y0;
    for (let x = 0; x < w; x++) {
      const fx = clamp((x + .5) / cs - .5, 0, gw - 1), x0 = fx | 0, x1 = Math.min(gw - 1, x0 + 1), tx = fx - x0;
      const a = y0 * gw + x0, b = y0 * gw + x1, c = y1 * gw + x0, d = y1 * gw + x1, w0 = (1 - tx) * (1 - ty), w1 = tx * (1 - ty), w2 = (1 - tx) * ty, w3 = tx * ty;
      const br = R[a] * w0 + R[b] * w1 + R[c] * w2 + R[d] * w3, bg = G[a] * w0 + G[b] * w1 + G[c] * w2 + G[d] * w3, bb = B[a] * w0 + B[b] * w1 + B[c] * w2 + B[d] * w3;
      const i = y * w + x, p = 3 * i, r = f[p], gg = f[p + 1], bl = f[p + 2];
      // (1) khác về TÔNG MÀU so với nền (bất biến theo độ sáng => bóng đổ ~ 0)
      const b2 = br * br + bg * bg + bb * bb + 1e-6, dot = r * br + gg * bg + bl * bb, t2 = Math.max(0, r * r + gg * gg + bl * bl - dot * dot / b2);
      // (2) khác về ĐỘ SÁNG: chỉ khi nằm NGOÀI dải sáng của nền lân cận (gồm cả vùng sáng + vùng bóng)
      const lo = Math.min(Lo[a], Lo[b], Lo[c], Lo[d]), hi = Math.max(Hi[a], Hi[b], Hi[c], Hi[d]), Yp = .299 * r + .587 * gg + .114 * bl;
      const lo2 = strict ? lo - 1.5 : lo * 0.94 - 3, hi2 = strict ? hi + 1.5 : hi * 1.06 + 3; let al = 0;
      if (Yp < lo2) { const rho = Yp / Math.max(1, lo); let wt = 1; if (!strict && rho > 0.3) { const s = clamp((rho - 0.3) / 0.22, 0, 1); wt = 1 - 0.9 * s * s * (3 - 2 * s); } al = (Yp - lo2) * 1.7 * wt; }
      else if (Yp > hi2) al = (Yp - hi2) * 1.7;
      D[i] = Math.sqrt(t2 + al * al);
      if (X) { X.t2[i] = t2; X.dev[i] = Yp - (.299 * br + .587 * bg + .114 * bb); }
    }
  }
}

function dilate3(m, w, h) {
  const o = new Uint8Array(m.length);
  for (let y = 1; y < h - 1; y++) for (let x = 1; x < w - 1; x++) { const p = y * w + x;
    o[p] = (m[p] | m[p - 1] | m[p + 1] | m[p - w] | m[p + w] | m[p - w - 1] | m[p - w + 1] | m[p + w - 1] | m[p + w + 1]); }
  return o;
}
function erode3(m, w, h) {
  const o = new Uint8Array(m.length);
  for (let y = 1; y < h - 1; y++) for (let x = 1; x < w - 1; x++) { const p = y * w + x;
    o[p] = (m[p] & m[p - 1] & m[p + 1] & m[p - w] & m[p + w] & m[p - w - 1] & m[p - w + 1] & m[p + w - 1] & m[p + w + 1]); }
  return o;
}

function otsuF(D, hi) {
  const hs = new Float64Array(256), sc = 255 / hi; let n = 0, s = 0;
  for (let i = 0; i < D.length; i += 3) { const k = Math.min(255, (D[i] * sc) | 0); hs[k]++; n++; s += k; }
  let wb = 0, sb = 0, best = 0, t = 0;
  for (let i = 0; i < 256; i++) { wb += hs[i]; if (!wb) continue; const wf = n - wb; if (!wf) break; sb += i * hs[i];
    const v = wb * wf * Math.pow(sb / wb - (s - sb) / wf, 2); if (v > best) { best = v; t = i; } }
  return t / sc;
}


function maxFilter(D, w, h, r) {
  const t = new Float32Array(D.length), o = new Float32Array(D.length);
  for (let y = 0; y < h; y++) { const row = y * w; for (let x = 0; x < w; x++) { let m = 0; const a = Math.max(0, x - r), b = Math.min(w - 1, x + r); for (let k = a; k <= b; k++) { const v = D[row + k]; if (v > m) m = v; } t[row + x] = m; } }
  for (let y = 0; y < h; y++) { const a = Math.max(0, y - r), b = Math.min(h - 1, y + r); for (let x = 0; x < w; x++) { let m = 0; for (let k = a; k <= b; k++) { const v = t[k * w + x]; if (v > m) m = v; } o[y * w + x] = m; } }
  return o;
}

function fillHoles(m, w, h) {
  const n = w * h, seen = new Uint8Array(n), st = new Int32Array(n); let sp = 0;
  const push = p => { if (!m[p] && !seen[p]) { seen[p] = 1; st[sp++] = p; } };
  for (let x = 0; x < w; x++) { push(x); push((h - 1) * w + x); } for (let y = 0; y < h; y++) { push(y * w); push(y * w + w - 1); }
  while (sp) { const q = st[--sp], x = q % w; if (x > 0) push(q - 1); if (x < w - 1) push(q + 1); if (q >= w) push(q - w); if (q < n - w) push(q + w); }
  for (let i = 0; i < n; i++) if (!m[i] && !seen[i]) m[i] = 1;
}

/* ----------------------------------------------------------- tách vật thể */
// Nút chỉ khác nền ở ĐỘ SÁNG (không khác màu), nhỏ và gọn: nút sẫm/nhạt trên nền trung tính.
// Khi đó dung sai bóng đổ phía đó sẽ nuốt luôn nút -> cần tắt. Bóng đổ thật thì to/mảnh/không gọn nên không bị tính.
function polarity(f, w, h, grid) {
  const n = w * h, nc = grid.R.length, Yb = new Float32Array(nc);
  for (let i = 0; i < nc; i++) Yb[i] = .299 * grid.R[i] + .587 * grid.G[i] + .114 * grid.B[i];
  const Ds = new Float32Array(n), X = { t2: new Float32Array(n), dev: new Float32Array(n) };
  scoreD(f, w, h, Object.assign({}, grid, { Lo: Yb, Hi: Yb }), Ds, true, X);
  const Dq = box3(Ds, w, h), [q25] = quantiles(Dq, [.25], 3), T0 = Math.max(8, 6 * q25), m = new Uint8Array(n);
  for (let i = 0; i < n; i++) m[i] = Dq[i] > T0 ? 1 : 0;
  const L = label(m, w, h), sum = L.comps.map(() => ({ t: 0, d: 0 }));
  for (let i = 0; i < n; i++) { const l = L.lab[i]; if (l) { sum[l - 1].t += Math.sqrt(X.t2[i]); sum[l - 1].d += X.dev[i]; } }
  let Aall = 0, Adark = 0, Alight = 0, cnt = 0;
  L.comps.forEach((c, k) => {
    if (c.edge || c.a < n * 0.0003 || c.a > n * 0.01 || c.a / ((c.bw + 1) * (c.bh + 1)) < 0.45) return;
    Aall += c.a; cnt++; const mt = sum[k].t / c.a, md = sum[k].d / c.a;
    if (mt < 0.5 * Math.abs(md) && Math.abs(md) > 1.5 * T0) { if (md < 0) Adark += c.a; else Alight += c.a; }
  });
  const ok = cnt >= 5;
  return { dark: ok && Adark > 0.5 * Aall, light: ok && Alight > 0.5 * Aall, Yb, cnt };
}

// Pha nặng (chạy 1 lần cho mỗi ảnh): mô hình nền + điểm khác nền D + mức nhiễu thực đo
E.model = function (P) {
  const w = P.w, h = P.h, n = w * h, f = P.f, Y = new Float32Array(n);
  for (let i = 0, j = 0; i < n; i++, j += 3) Y[i] = .299 * f[j] + .587 * f[j + 1] + .114 * f[j + 2];
  const cs = Math.max(24, Math.round(w / 12));
  const gb = globalBg(f, n), tol = 0.05;
  // lượt 0: nền = màu chiếm đa số của từng vùng (chỉ các điểm cùng tông màu nền chung bỏ phiếu)
  let grid = estGrid(f, Y, w, h, cs, null, gb, tol), D = new Float32Array(n);
  scoreD(f, w, h, grid, D); D = box3(D, w, h);
  const [, md] = quantiles(D, [.1, .5], 3);
  let T0 = Math.max(5, 4.5 * md), ex = new Uint8Array(n);
  for (let i = 0; i < n; i++) ex[i] = D[i] > T0 ? 1 : 0;
  ex = dilate3(dilate3(dilate3(ex, w, h), w, h), w, h);
  // lượt 1-2: ước lượng lại nền chỉ từ vùng không phải vật thể
  for (let pass = 0; pass < 2; pass++) {
    grid = estGrid(f, Y, w, h, cs, ex, gb, tol); scoreD(f, w, h, grid, D); D = box3(D, w, h);
    if (pass === 0) { const [, m2] = quantiles(D, [.1, .5], 3); T0 = Math.max(5, 4.2 * Math.min(m2, md)); ex = new Uint8Array(n); for (let i = 0; i < n; i++) ex[i] = D[i] > T0 ? 1 : 0; ex = dilate3(dilate3(dilate3(ex, w, h), w, h), w, h); }
  }
  // mức nhiễu thực đo của nền => ngưỡng sàn
  // nút chỉ-khác-độ-sáng: tắt dung sai bóng đổ phía tương ứng rồi tính lại điểm số
  const pol = polarity(f, w, h, grid);
  if (pol.dark || pol.light) {
    grid = Object.assign({}, grid, { Lo: pol.dark ? pol.Yb : grid.Lo, Hi: pol.light ? pol.Yb : grid.Hi });
    scoreD(f, w, h, grid, D); D = box3(D, w, h);
    const [, m4] = quantiles(D, [.1, .5], 3), T4 = Math.max(5, 4.2 * m4); ex = new Uint8Array(n); for (let i = 0; i < n; i++) ex[i] = D[i] > T4 ? 1 : 0; ex = dilate3(dilate3(dilate3(ex, w, h), w, h), w, h);
  }
  // loại cả những vùng chỉ lộ ra là 'không phải nền' ở lượt cuối (mép bàn, vật lạ ở góc ảnh) để chúng không kéo ngưỡng sàn lên cao
  { const [, m3] = quantiles(D, [.1, .5], 3), T1 = Math.max(5, 4.2 * m3); let e2 = new Uint8Array(n); for (let i = 0; i < n; i++) e2[i] = D[i] > T1 ? 1 : 0; e2 = dilate3(dilate3(dilate3(e2, w, h), w, h), w, h); for (let i = 0; i < n; i++) if (e2[i]) ex[i] = 1; }
  const bgv = []; for (let i = 0; i < n; i += 3) if (!ex[i]) bgv.push(D[i]);
  bgv.sort((a, b) => a - b);
  const q = bgv.length > 50 ? bgv[Math.floor(.997 * (bgv.length - 1))] : 8;
  const rx = Math.max(3, Math.round(w / 130));
  return { w, h, D, M: maxFilter(D, w, h, rx), floorT: Math.max(6, 1.25 * q), noiseQ: q, stats: P.stats, grid, f, ex, pol: { dark: pol.dark, light: pol.light, cnt: pol.cnt } };
};

// Pha nhẹ (chạy lại khi kéo thanh trượt): ngưỡng cục bộ + lấp lỗ + gán nhãn. opt: {sens (-40..40), glass, kappa}
E.mask = function (mo, opt) {
  opt = opt || {};
  const w = mo.w, h = mo.h, n = w * h, D = mo.D, M = mo.M, floorT = mo.floorT;
  const sens = opt.sens || 0, mul = Math.pow(2, sens / 40), T = floorT * mul;
  // Ngưỡng cục bộ: biên mỗi vật thể ở KAPPA x độ tương phản của chính nó (cắt bóng viền/quầng mờ, diện tích nhất quán)
  const KAPPA = opt.kappa == null ? 0.05 : opt.kappa;
  let m = new Uint8Array(n);
  for (let i = 0; i < n; i++) m[i] = D[i] > T && D[i] > KAPPA * M[i] ? 1 : 0;
  if (opt.glass) { // thêm viền mảnh của nút trong suốt: dùng điểm số NGHIÊM NGẶT (mọi lệch độ sáng so với nền đều tính, kể cả trong vùng bóng)
    if (!mo.Dg) {
      const g = mo.grid, nc = g.R.length, Yb = new Float32Array(nc); for (let i = 0; i < nc; i++) Yb[i] = .299 * g.R[i] + .587 * g.G[i] + .114 * g.B[i];
      const Dg = new Float32Array(n); scoreD(mo.f, w, h, Object.assign({}, g, { Lo: Yb, Hi: Yb }), Dg, true); mo.Dg = box3(Dg, w, h);
      const bgv = []; for (let i = 0; i < n; i += 3) if (!mo.ex[i]) bgv.push(mo.Dg[i]); bgv.sort((a, b) => a - b);
      // viền mảnh của chính nút trong suốt nằm trong 'nền' nên đuôi phân bố bị nhiễm: dùng phân vị 80% (bền) nhân hệ số thay vì phân vị 99.7%
      mo.floorTg = Math.max(mo.floorT, 2.4 * (bgv.length > 50 ? bgv[Math.floor(.8 * (bgv.length - 1))] : 4));
    }
    const Dg = mo.Dg, eT = Math.max(mo.floorTg * (opt.gk == null ? 1.3 : opt.gk), 8);
    for (let y = 1; y < h - 1; y++) for (let x = 1; x < w - 1; x++) { const p = y * w + x; if (Math.abs(Dg[p + 1] - Dg[p - 1]) + Math.abs(Dg[p + w] - Dg[p - w]) > eT) m[p] = 1; }
    m = dilate3(dilate3(m, w, h), w, h); m = erode3(erode3(m, w, h), w, h);
  }
  if (opt.roi) { const R = opt.roi; for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) if (x < R.x0 || x >= R.x1 || y < R.y0 || y >= R.y1) m[y * w + x] = 0; }
  fillHoles(m, w, h);
  const L = label(m, w, h);
  return { w, h, m, lab: L.lab, comps: L.comps, D, T, floorT, stats: mo.stats };
};

E.segment = function (P, opt) { return E.mask(E.model(P), opt); };

// Thống kê nhanh trên 1 khung hình (để quyết định có cần gộp nhiều khung không)
E.quick = function (img) {
  const w = img.width, h = img.height, d = img.data, cw = Math.min(w, 320), ch = Math.min(h, 240), x0 = (w - cw) >> 1, y0 = (h - ch) >> 1;
  const Y = new Float32Array(cw * ch);
  for (let y = 0; y < ch; y++) for (let x = 0; x < cw; x++) { const p = 4 * ((y0 + y) * w + x0 + x); Y[y * cw + x] = .299 * d[p] + .587 * d[p + 1] + .114 * d[p + 2]; }
  const [, med] = quantiles(Y, [.1, .5], 2);
  return { median: med, noise: noiseSigma(Y, cw, ch) };
};

function label(m, w, h) {
  const n = w * h, lab = new Int32Array(n), comps = [], st = new Int32Array(n); let id = 0;
  for (let p = 0; p < n; p++) {
    if (!m[p] || lab[p]) continue; id++; let sp = 0, a = 0, sx = 0, sy = 0, x0 = w, x1 = 0, y0 = h, y1 = 0; st[sp++] = p; lab[p] = id;
    while (sp) { const q = st[--sp], x = q % w, y = (q / w) | 0; a++; sx += x; sy += y; if (x < x0) x0 = x; if (x > x1) x1 = x; if (y < y0) y0 = y; if (y > y1) y1 = y;
      if (x > 0 && m[q - 1] && !lab[q - 1]) { lab[q - 1] = id; st[sp++] = q - 1; }
      if (x < w - 1 && m[q + 1] && !lab[q + 1]) { lab[q + 1] = id; st[sp++] = q + 1; }
      if (y > 0 && m[q - w] && !lab[q - w]) { lab[q - w] = id; st[sp++] = q - w; }
      if (y < h - 1 && m[q + w] && !lab[q + w]) { lab[q + w] = id; st[sp++] = q + w; } }
    comps.push({ a, x: sx / a, y: sy / a, bw: x1 - x0, bh: y1 - y0, edge: x0 === 0 || y0 === 0 || x1 === w - 1 || y1 === h - 1 });
  }
  return { lab, comps };
}

/* ------------------------------------------------------------------- đếm */
function autoUnit(arr) {
  if (!arr.length) return 0; const m = new Map(), bin = a => Math.round(Math.log(a) / 0.223);
  arr.forEach(a => { const b = bin(a); m.set(b, (m.get(b) || 0) + 1); });
  let bb = 0, bc = -1; for (const [b, c] of m) { const cc = c + (m.get(b - 1) || 0) * .5 + (m.get(b + 1) || 0) * .5; if (cc > bc || (cc === bc && b < bb)) { bc = cc; bb = b; } }
  const sel = arr.filter(a => Math.abs(bin(a) - bb) <= 1).sort((x, y) => x - y); return sel[sel.length >> 1];
}
E.autoUnit = autoUnit;

function dist(m, w, h) {
  const n = w * h, d = new Float32Array(n), S = 1.414; for (let i = 0; i < n; i++) d[i] = m[i] ? 1e4 : 0;
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) { const p = y * w + x; if (!d[p]) continue; let v = d[p];
    if (x > 0) v = Math.min(v, d[p - 1] + 1);
    if (y > 0) { v = Math.min(v, d[p - w] + 1); if (x > 0) v = Math.min(v, d[p - w - 1] + S); if (x < w - 1) v = Math.min(v, d[p - w + 1] + S); } d[p] = v; }
  for (let y = h - 1; y >= 0; y--) for (let x = w - 1; x >= 0; x--) { const p = y * w + x; if (!d[p]) continue; let v = d[p];
    if (x < w - 1) v = Math.min(v, d[p + 1] + 1);
    if (y < h - 1) { v = Math.min(v, d[p + w] + 1); if (x < w - 1) v = Math.min(v, d[p + w + 1] + S); if (x > 0) v = Math.min(v, d[p + w - 1] + S); } d[p] = v; }
  return d;
}
const NECK = 0.7;
function groupsOf(p, dt, w) {
  const n = p.length; if (n < 2) return p.slice(); const par = p.map((_, i) => i), f = i => par[i] === i ? i : (par[i] = f(par[i]));
  for (let i = 0; i < n; i++) for (let j = i + 1; j < n; j++) { const [x1, y1, v1] = p[i], [x2, y2, v2] = p[j], L = Math.max(1, Math.round(Math.hypot(x2 - x1, y2 - y1))); let mn = 1e9;
    for (let t = 0; t <= L; t++) { const x = Math.round(x1 + (x2 - x1) * t / L), y = Math.round(y1 + (y2 - y1) * t / L); mn = Math.min(mn, dt[y * w + x]); }
    if (mn >= NECK * Math.min(v1, v2)) par[f(i)] = f(j); }
  const best = {}; p.forEach((q, i) => { const r = f(i); if (!best[r] || q[2] > best[r][2]) best[r] = q; }); return Object.values(best);
}
function findPeaks(r, dt, u) {
  const rr = Math.sqrt(u / Math.PI), w = r.w, h = r.h, th = Math.max(2, .55 * rr);
  for (let y = 1; y < h - 1; y++) for (let x = 1; x < w - 1; x++) { const p = y * w + x, l = r.lab[p]; if (!l) continue; const c = r.comps[l - 1]; if (!c.cl) continue; const v = dt[p]; if (v < th) continue;
    if (v >= dt[p - 1] && v >= dt[p + 1] && v >= dt[p - w] && v >= dt[p + w] && v >= dt[p - w - 1] && v >= dt[p - w + 1] && v >= dt[p + w - 1] && v >= dt[p + w + 1]) (c.cand = c.cand || []).push([x, y, v]); }
  const s2 = 1.44 * rr * rr;
  for (const c of r.comps) if (c.cl) { c.pk = []; (c.cand || []).sort((a, b) => b[2] - a[2]).forEach(q => { if (c.pk.every(o => (o[0] - q[0]) ** 2 + (o[1] - q[1]) ** 2 >= s2)) c.pk.push(q); }); c.reps = groupsOf(c.pk, dt, w); }
}

// Ước lượng diện tích 1 nút: dùng các thành phần chỉ có MỘT đỉnh khoảng cách (không có "chỗ thắt"), không phụ thuộc cụm dính
function estimateUnit(r, dt) {
  const w = r.w, h = r.h, n = w * h;
  for (const c of r.comps) { c.rmax = 0; c.cl = false; c.cand = null; c.pk = null; c.reps = null; }
  for (let p = 0; p < n; p++) { const l = r.lab[p]; if (l) { const c = r.comps[l - 1]; if (dt[p] > c.rmax) c.rmax = dt[p]; } }
  // Mảnh vụn/vệt bóng: nhỏ, mảnh, bám viền -> bán kính nội tiếp rất nhỏ so với diện tích. Loại khỏi ước lượng kích thước và khỏi đếm.
  for (const c of r.comps) c.wisp = c.a < 0.02 * n && Math.PI * c.rmax * c.rmax / c.a < 0.1;
  const cand = r.comps.filter(c => !c.edge && !c.wisp && c.a >= n * 0.0005 && c.a < 0.3 * n);
  const au0 = autoUnit(cand.map(c => c.a));
  if (!cand.length) return { u: 0, au0: 0 };
  const rs = cand.map(c => c.rmax).sort((a, b) => a - b), r0 = rs[rs.length >> 1], u0 = Math.PI * r0 * r0;
  for (const c of cand) c.cl = c.a >= 1.35 * u0;
  if (cand.some(c => c.cl)) findPeaks(r, dt, u0);
  const singles = cand.filter(c => !c.cl || (c.reps && c.reps.length <= 1)).map(c => c.a).filter(a => a < 2.4 * u0).sort((a, b) => a - b);
  for (const c of r.comps) { c.cl = false; c.cand = null; c.pk = null; c.reps = null; }
  // Chọn "kích thước điển hình" theo khối lượng diện tích (mảnh vụn nhiều nhưng nhỏ không thắng được vài nút nguyên vẹn)
  const wmode = arr => { const m = new Map(), bin = a => Math.round(Math.log(a) / 0.28); arr.forEach(a => m.set(bin(a), (m.get(bin(a)) || 0) + a));
    let bb = 0, bc = -1; for (const [b, c] of m) { const cc = c + (m.get(b - 1) || 0) * .5 + (m.get(b + 1) || 0) * .5; if (cc > bc) { bc = cc; bb = b; } }
    const sel = arr.filter(a => Math.abs(bin(a) - bb) <= 1); return sel[sel.length >> 1]; };
  const minS = n * 0.0008, sg2 = singles.filter(a => a >= minS);
  const u = sg2.length >= 3 ? wmode(sg2) : sg2.length === 2 && sg2[1] < 1.4 * sg2[0] ? sg2[0] : (au0 && au0 < 1.5 * u0 ? au0 : u0);
  return { u, au0, r0, nS: sg2.length, src: sg2.length >= 2 ? 'single' : (au0 && au0 < 1.5 * u0 ? 'mode' : 'dt') };
}
E.estimateUnit = estimateUnit;

// r: kết quả segment(). opt: {unit (tỉ lệ diện tích ảnh, hoặc null=tự động), minf (0.15..0.8)}
E.count = function (r, opt) {
  opt = opt || {}; const w = r.w, h = r.h, minf = opt.minf == null ? .4 : opt.minf;
  const dt = dist(r.m, w, h), est = estimateUnit(r, dt), au = est.u;
  const unit = opt.unit, u = unit ? unit * w * h : au, warn = !!(unit && au && (u / au > 2.5 || u / au < 0.4));
  const items = []; let total = 0, multi = 0;
  if (u) {
    for (const c of r.comps) c.cl = c.a >= u * Math.max(1.6, minf);
    if (r.comps.some(c => c.cl)) findPeaks(r, dt, u);
    for (const c of r.comps) {
      if (c.wisp || c.a < u * minf || c.a > 0.3 * w * h || (c.edge && (c.bw > 0.5 * w || c.bh > 0.5 * h || c.a > u * 3))) continue;
      const ka = c.a < 1.6 * u ? 1 : Math.round(c.a / u), rp = c.reps || [], rm = c.cand && c.cand.length ? c.cand.reduce((m, q) => Math.max(m, q[2]), 0) : 0, solid = rm ? c.a / (Math.PI * rm * rm) : 1;
      const k = c.cl ? (rp.length >= 2 ? Math.max(ka, Math.round((rp.length + ka) / 2)) : ((ka >= 2 && solid > 1.7) || ka >= 3 ? ka : 1)) : 1;
      if (k === 1) items.push({ x: c.x, y: c.y, k: 1 });
      else if (rp.length >= k) for (let i = 0; i < k; i++) items.push({ x: rp[i][0], y: rp[i][1], k: 1, c: 1 });
      else items.push({ x: c.x, y: c.y, k, c: 1 });
    }
  }
  total = items.reduce((t, q) => t + q.k, 0); multi = items.filter(q => q.c).reduce((t, q) => t + q.k, 0);
  return { items, total, multi, u, au, warn, nS: est.nS, src: est.src };
};


// Đếm có tự kiểm tra: thử chế độ thường; nếu kích thước nút phi lý/mặt nạ vỡ vụn thì tự thử chế độ viền mảnh (glass).
// Trả về {S: kết quả mask, C: kết quả đếm, glass: đã dùng glass, lowConf: không đủ tin cậy}
E.run = function (mo, opt) {
  opt = opt || {}; const n = mo.w * mo.h;
  // không có nút nào nằm riêng để học kích thước mà ảnh lại có nhiều vật -> kích thước ước lượng kém tin cậy
  const lowUnitOf = C => !opt.unit && C.nS < 2 && C.total >= 4;
  const plausible = (S, C) => {
    if (opt.unit) return C.total < 3000;           // người dùng đã chọn mẫu: chỉ chặn số vô lý
    if (!C.u || C.u < n * 0.0003 || C.u > n * 0.2) return false;
    let cov = 0; for (let i = 0; i < n; i += 4) cov += S.m[i]; if (cov / (n / 4) > 0.7) return false;
    return C.total < 3000;
  };
  const S1 = E.mask(mo, Object.assign({}, opt, { glass: !!opt.glass })), C1 = E.count(S1, opt);
  if (opt.glass || plausible(S1, C1)) return { S: S1, C: C1, glass: !!opt.glass, lowConf: !plausible(S1, C1) || lowUnitOf(C1) };
  const S2 = E.mask(mo, Object.assign({}, opt, { glass: true })), C2 = E.count(S2, opt);
  if (plausible(S2, C2)) return { S: S2, C: C2, glass: true, auto: true, lowConf: lowUnitOf(C2) };
  return { S: S1, C: C1, glass: false, lowConf: true };
};

/* ---------------------------------------------------------- bố cục 5 vùng */
// Dải mẫu bên trái gồm 4 ô chồng dọc (nhân viên đặt 1 nút mẫu ở 4 góc độ), vùng đếm (5) chiếm phần còn lại.
// Mẫu và vật cần đếm nằm CHUNG một ảnh nên cùng khoảng cách/góc máy => kích thước 1 nút luôn đúng cho ảnh đó.
E.LAYOUT_SW = 0.2;
E.layout = function (w, h, sw) {
  sw = sw || E.LAYOUT_SW; const sx = Math.round(w * sw), cells = [];
  for (let i = 0; i < 4; i++) cells.push({ x0: 0, y0: Math.round(i * h / 4), x1: sx, y1: Math.round((i + 1) * h / 4) });
  const g = Math.max(3, Math.round(w * 0.006));
  return { sx, cells, zone: { x0: sx + g, y0: 0, x1: w, y1: h } };
};
// Đo diện tích nút mẫu trong 4 ô. Trả {areas (px), ok[], cut[], unit (tỉ lệ diện tích ảnh), nvalid, cv}
E.samples = function (mo, opt, lay) {
  const w = mo.w, h = mo.h, n = w * h, S = E.mask(mo, Object.assign({}, opt, { roi: null, unit: null }));
  lay = lay || E.layout(w, h); const inset = Math.max(3, Math.round(w * 0.006)), minA = n * 0.0008;
  const big = new Uint8Array(S.comps.length + 1); S.comps.forEach((c, i) => { big[i + 1] = c.a >= n * 0.0003 ? 1 : 0; });
  const areas = [], ok = [], cut = [];
  for (const c of lay.cells) {
    const x0 = c.x0 + inset, x1 = c.x1 - inset, y0 = c.y0 + inset, y1 = c.y1 - inset; let a = 0, bx0 = 1e9, bx1 = -1, by0 = 1e9, by1 = -1;
    for (let y = y0; y < y1; y++) for (let x = x0; x < x1; x++) { const l = S.lab[y * w + x]; if (l && big[l]) { a++; if (x < bx0) bx0 = x; if (x > bx1) bx1 = x; if (y < by0) by0 = y; if (y > by1) by1 = y; } }
    // nút chạm mép ô (lấn ra ngoài/dính ô bên cạnh) -> mẫu không đáng tin
    const t = a > 0 && (bx0 <= x0 + 1 || bx1 >= x1 - 2 || by0 <= y0 + 1 || by1 >= y1 - 2);
    areas.push(a); cut.push(t); ok.push(a >= minA && !t);
  }
  let v = areas.filter((_, i) => ok[i]).sort((x, y) => x - y);
  if (v.length >= 3) { const med = v[v.length >> 1]; v = v.filter(a => a >= 0.5 * med && a <= 1.8 * med); }   // loại ô có 2 nút / sai
  const mean = v.length ? v.reduce((x, y) => x + y, 0) / v.length : 0, sd = v.length > 1 ? Math.sqrt(v.reduce((t, a) => t + (a - mean) ** 2, 0) / v.length) : 0;
  return { areas, ok, cut, used: v, unit: mean / n, nvalid: v.length, cv: mean ? sd / mean : 0 };
};
// Đếm theo bố cục 5 vùng. Có >=2 ô mẫu hợp lệ -> dùng kích thước mẫu; thiếu -> tự ước lượng trong vùng 5 (và báo).
E.run5 = function (mo, opt) {
  opt = opt || {}; const lay = E.layout(mo.w, mo.h);
  let sm = E.samples(mo, opt, lay), glass = !!opt.glass;
  if (sm.nvalid < 2 && !opt.glass) { const s2 = E.samples(mo, Object.assign({}, opt, { glass: true }), lay); if (s2.nvalid >= 2) { sm = s2; glass = true; } }
  const o = Object.assign({}, opt, { roi: lay.zone, glass });
  if (!opt.unit && sm.nvalid >= 2) o.unit = sm.unit;
  const R = E.run(mo, o); R.samples = sm; R.lay = lay; R.fromSample = !opt.unit && sm.nvalid >= 2; return R;
};

/* ---------------------------------------------------------- dốc trượt (video) */
// Đếm nút đi qua vạch. Khác bản cũ: ngưỡng theo mức nhiễu từng điểm ảnh (học lúc "học nền") + bù phơi sáng tự động.
E.Chute = function (fw, fh) { this.fw = fw; this.fh = fh; this.reset(); };
E.Chute.prototype.reset = function () {
  const n = this.fw * this.fh;
  this.s1 = new Float32Array(3 * n); this.s2 = new Float32Array(3 * n); this.bgm = new Float32Array(3 * n); this.sig = new Float32Array(n);
  this.calib = 12; this.ncal = 0; this.trk = []; this.Ss = []; this.cnt = 0; this.gain = 1; this.ready = false; this.fn = 0;
};
E.Chute.prototype.resetCount = function () { this.cnt = 0; this.trk = []; this.Ss = []; };
E.Chute.prototype._med = a => a.length ? a.slice().sort((x, y) => x - y)[a.length >> 1] : 0;
// d: dữ liệu RGBA của khung fw x fh. prm: {sens (-20..25), thick (3..20 %), pos (10..90 %), hz (bool)}
E.Chute.prototype.step = function (d, prm) {
  const fw = this.fw, fh = this.fh, n = fw * fh, med = this._med;
  if (!this.ready) {
    for (let i = 0; i < n; i++) for (let c = 0; c < 3; c++) { const v = d[4 * i + c]; this.s1[3 * i + c] += v; this.s2[3 * i + c] += v * v; }
    if (++this.ncal >= this.calib) {
      const k = this.ncal;
      for (let i = 0; i < n; i++) { let sg = 0; for (let c = 0; c < 3; c++) { const m = this.s1[3 * i + c] / k; this.bgm[3 * i + c] = m; sg += Math.sqrt(Math.max(0, this.s2[3 * i + c] / k - m * m)); } this.sig[i] = sg; }
      // làm mịn sig (nhiễu tại 1 điểm ảnh ước lượng từ 12 mẫu còn dao động)
      const t = new Float32Array(n); for (let y = 1; y < fh - 1; y++) for (let x = 1; x < fw - 1; x++) { let a = 0; for (let j = -1; j <= 1; j++) for (let i = -1; i <= 1; i++) a += this.sig[(y + j) * fw + x + i]; t[y * fw + x] = a / 9; }
      for (let i = 0; i < n; i++) if (t[i]) this.sig[i] = t[i];
      this.s1 = this.s2 = null; this.ready = true; return { calibrating: false, justReady: true };
    }
    return { calibrating: true };
  }
  const thMin = 45 - (prm.sens || 0), hz = prm.hz !== false, L = hz ? fw : fh, P = hz ? fh : fw;
  const bw = Math.max(2, Math.round(P * (prm.thick || 8) / 100)), p0 = Math.min(P - bw, Math.max(0, Math.round(P * (prm.pos || 50) / 100 - bw / 2))), occ = new Uint8Array(L);
  // bù lệch phơi sáng toàn khung (camera tự điều chỉnh): trung vị tỉ lệ sáng trên lưới thưa
  const rs = []; for (let y = 2; y < fh; y += 7) for (let x = 2; x < fw; x += 7) { const i = y * fw + x, bl = .299 * this.bgm[3 * i] + .587 * this.bgm[3 * i + 1] + .114 * this.bgm[3 * i + 2]; if (bl > 12) rs.push((.299 * d[4 * i] + .587 * d[4 * i + 1] + .114 * d[4 * i + 2]) / bl); }
  const g = rs.length ? Math.min(1.7, Math.max(0.6, med(rs))) : 1; this.gain = this.gain * .7 + g * .3;
  const G = this.gain, bgm = this.bgm, sig = this.sig, K = 2.6;
  for (let i = 0; i < n; i++) {
    const p = 4 * i, q = 3 * i, dr = d[p] - G * bgm[q], dg = d[p + 1] - G * bgm[q + 1], db = d[p + 2] - G * bgm[q + 2];
    const th = Math.max(thMin, K * sig[i] * G);
    if (Math.abs(dr) + Math.abs(dg) + Math.abs(db) > th) { const x = i % fw, y = (i / fw) | 0, al = hz ? x : y, ac = hz ? y : x; if (ac >= p0 && ac < p0 + bw) occ[al] = 1; }
    else { bgm[q] += (d[p] / G - bgm[q]) * .02; bgm[q + 1] += (d[p + 1] / G - bgm[q + 1]) * .02; bgm[q + 2] += (d[p + 2] / G - bgm[q + 2]) * .02; }
  }
  const segs = []; let a = -1, gp = 0;
  for (let k = 0; k <= L; k++) { if (k < L && occ[k]) { if (a < 0) a = k; gp = 0; } else if (a >= 0 && (++gp > 2 || k === L)) { const b = k - gp; if (b - a + 1 >= 3) segs.push({ a, b }); a = -1; gp = 0; } }
  const trk = this.trk, Ss = this.Ss; for (const t of trk) t.m = 0;
  for (const s of segs) { const len = s.b - s.a + 1; let t = trk.find(t => !t.m && s.a <= t.b + 2 && s.b >= t.a - 2);
    if (t) { t.a = s.a; t.b = s.b; t.f++; t.S += len; t.m = 1; } else trk.push({ a: s.a, b: s.b, f: 1, S: len, m: 1, c: 0 }); }
  const m = med(Ss);
  this.trk = trk.filter(t => { if (!t.m) { this._finish(t); return false; }
    if (Ss.length >= 3 && m && t.S >= 2.2 * m) { const k = Math.floor(t.S / m); this.cnt += k; t.c += k; t.S -= k * m; } return true; });
  return { calibrating: false, segs, p0, bw, hz, cnt: this.cnt };
};
E.Chute.prototype._finish = function (t) {
  if (t.S < 8 && !t.c) return; const Ss = this.Ss, m = this._med(Ss); let k;
  if (Ss.length >= 3 && m) { k = Math.round(t.S / m); if (!t.c) k = Math.max(1, k); } else k = t.c ? 0 : 1;
  this.cnt += k; if (!t.c && (Ss.length < 3 || t.S < 1.7 * m)) Ss.push(t.S); if (Ss.length > 40) Ss.shift();
};

if (typeof module !== 'undefined' && module.exports) module.exports = E; else root.DN = E;
})(typeof self !== 'undefined' ? self : this);
