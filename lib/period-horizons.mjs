// Descriptive, fixed-weight observations. No order creation, training or probability estimates.
// The caller supplies completed, split-adjusted sessions and only reports already public at that close.
const DAY = 86_400_000;
const positive = n => Number.isFinite(n) && n >= Number.EPSILON && n <= Number.MAX_SAFE_INTEGER;
const validBar = b => b && [b.open, b.high, b.low, b.close, b.volume].every(positive)
  && b.low <= Math.min(b.open, b.close) && b.high >= Math.max(b.open, b.close);
// Shared, bounded cache for the common trading calendar across all symbols.
const dayNumbers = new Map();
function dayNumber(date) {
  if (dayNumbers.has(date)) return dayNumbers.get(date);
  if (typeof date !== 'string' || !/^\d{4}-\d\d-\d\d$/.test(date)) return NaN;
  const t = Date.parse(date);
  if (!Number.isFinite(t) || new Date(t).toISOString().slice(0, 10) !== date) return NaN;
  if (dayNumbers.size < 1024) dayNumbers.set(date, t / DAY);
  return t / DAY;
}

// Never skip a bad observation to complete a window. Break at gaps in the
// reference calendar or a long break in both feeds. Preserve usable recent history.
function contiguous(data, preceding) {
  let i = data.length, next;
  while (i > 0 && data.length - i < 505) {
    const b = data[i - 1], day = dayNumber(b?.date);
    if (!validBar(b) || !Number.isFinite(day)) break;
    if (next !== undefined && (next <= day || next - day > 7 ||
      preceding?.get(data[i].date) > b.date)) break;
    next = day;
    i--;
  }
  return data.slice(i);
}

const ret = (bars, n) => bars.at(-1).close / bars.at(-1 - n).close - 1;
const mean = (bars, n) => bars.slice(-n).reduce((sum, b) => sum + b.close, 0) / n;
const percent = x => (Math.abs(x) * 100).toFixed(1) + '%';
const signed = x => (x >= 0.0005 ? '+' : x <= -0.0005 ? '−' : '') + percent(x);
const movement = x => Math.abs(x) < 0.0005 ? '大致持平' : (x > 0 ? '上漲 ' : '下跌 ') + percent(x);
const gap = x => (Math.abs(x) < 0.0005 ? '與大盤持平' : (x > 0 ? '領先' : '落後') + '大盤');
const points = x => signed(x).slice(0, -1) + ' 個百分點';
function drawdown(bars) {
  let peak = 0, worst = 0;
  for (const {close} of bars) {
    peak = Math.max(peak, close);
    worst = Math.max(worst, 1 - close / peak);
  }
  return {worst, current: 1 - bars.at(-1).close / peak};
}

// A flat session contributes half its volume to either side. This describes
// volume on up vs down days, not the direction of individual trades.
function volumeShare(bars, n) {
  let up = 0, total = 0;
  for (let i = bars.length - n; i < bars.length; i++) {
    const {close, volume} = bars[i];
    up += volume * (1 + Math.sign(close - bars[i - 1].close)) / 2;
    total += volume;
  }
  return up / total;
}

// Linear scales, clipped at both ends. A drawdown can only detract from
// neutral (50), so a flat stock gets no positive return signal for being quiet.
const edge = (x, width) => 50 + 50 * x / width;
function metric(label, value, note, weight, raw) {
  const score = Math.min(100, Math.max(0, Math.round(raw)));
  return {label, value, note, score, weight};
}
function relative(bars, spy, n, weight, width) {
  const stock = ret(bars, n), market = ret(spy, n);
  return metric(n + ' 日與大盤比', points(stock - market),
    '個股' + movement(stock) + '，大盤（SPY）' + movement(market) + '。',
    weight, edge(stock - market, width));
}
function demand(share, n, weight) {
  return metric('上漲日成交量占比', percent(share),
    '近 ' + n + ' 日中，上漲日占總成交量的比例。平盤算一半。',
    weight, edge(share - 0.5, 0.5));
}
function drop(worst, n, weight, width) {
  return metric('最大回跌', percent(worst), '近 ' + n + ' 個交易日，從高點到之後低點的最大跌幅。',
    weight, edge(-worst, width));
}
function ready(horizon, metrics, summary, risks, review, mixed = false) {
  const score = Math.round(metrics.reduce((sum, m) => sum + m.score * m.weight, 0) / 100);
  const label = horizon + (mixed ? '分歧' : score >= 65 ? '偏強' : score <= 35 ? '偏弱' : '中性');
  return {state: 'ready', score, label, summary, metrics, risks, review};
}
function insufficient(n, compare = true) {
  const need = compare ? '個股和大盤（SPY）同日的' : '個股的';
  return {state: 'insufficient', score: null, label: '資料不足', metrics: [], risks: [],
    summary: '需要至少 ' + n + ' 個連續交易日，且有' + need + '完整收盤資料。',
    review: '等資料補齊後再查看，缺漏的交易日不會用估算值替代。'};
}

function shortView(bars, spy) {
  const move = ret(bars, 15), diff = move - ret(spy, 15), recent = ret(bars, 5);
  const share = volumeShare(bars, 5), {worst} = drawdown(bars.slice(-16));
  const metrics = [
    metric('15 日漲跌', signed(move), '比較最近收盤價和 15 個交易日前的收盤價。', 35, edge(move, 0.12)),
    relative(bars, spy, 15, 30, 0.08), demand(share, 5, 15), drop(worst, 15, 20, 0.15),
  ];
  const risks = [];
  if (move > 0 && recent < -0.01) risks.push('近 15 日雖然上漲，最近 5 日卻下跌 ' + percent(recent) + '。');
  if (recent > 0 && share < 0.4) risks.push('近 5 日股價上漲，但成交量集中在下跌日。');
  if (worst >= 0.08) risks.push('近 15 日曾從高點跌了 ' + percent(worst) + '，短線波動較大。');
  return ready('短線', metrics,
    '近 15 個交易日' + movement(move) + '，' + gap(diff) + '。這是走勢觀察，與短線選股評分分開。',
    risks, '下次收盤後，看看近 5 日上漲日的成交量能否' + (share >= 0.5 ? '維持在' : '回到') + '一半以上。');
}

function mediumView(bars, spy) {
  const three = ret(bars, 63) - ret(spy, 63), six = ret(bars, 126) - ret(spy, 126);
  const avg50 = mean(bars, 50), trend = avg50 / mean(bars, 150) - 1, spot = bars.at(-1).close / avg50 - 1;
  const {worst} = drawdown(bars.slice(-127)), share = volumeShare(bars, 20);
  const metrics = [
    relative(bars, spy, 63, 20, 0.15), relative(bars, spy, 126, 20, 0.25),
    metric('50 日與 150 日均價', signed(trend), '正值代表近 50 日的平均收盤價較高。', 25, edge(trend, 0.12)),
    metric('收盤與 50 日均價', signed(spot), '正值代表最新收盤價高於近 50 日平均。', 10, edge(spot, 0.10)),
    demand(share, 20, 10), drop(worst, 126, 15, 0.30),
  ];
  const risks = [];
  if (three < 0 && six > 0) risks.push('半年還領先大盤，但近 3 個月已落後。');
  if (trend > 0 && spot < 0) risks.push('50 日均價高於 150 日均價，但股價已低於 50 日均價。');
  if (ret(bars, 126) < 0 && six > 0) risks.push('雖然贏過大盤，股價半年來仍下跌。');
  if (worst >= 0.2) risks.push('過去半年曾從高點下跌 ' + percent(worst) + '，持有期間可能有明顯波動。');
  const mixed = (three * six < 0 && Math.min(Math.abs(three), Math.abs(six)) > 0.03)
    || (trend * three < 0 && Math.abs(trend) > 0.03 && Math.abs(three) > 0.05);
  const compare = gap(three) === gap(six) ? '近 3 個月和 6 個月都' + gap(three)
    : '近 3 個月' + gap(three) + '，近 6 個月' + gap(six);
  return ready('中線', metrics, compare + '。最新收盤價' + (Math.abs(spot) < 0.0005 ? '接近' : spot > 0 ? '高於' : '低於') + ' 50 日均價。',
    risks, '月底再看股價能否' + (spot >= 0 ? '守住' : '站回') + ' 50 日均價，並比較近 3 個月與大盤的差距。', mixed);
}

function financialMetrics(f, asOf) {
  if (typeof f?.year !== 'string' || !/^\d{4}$/.test(f.year)) return [];
  const age = Number(asOf.slice(0, 4)) - Number(f.year);
  if (age < 0 || age > 2 || (f.filed != null && !(dayNumber(f.filed) <= dayNumber(asOf)))) return [];
  const rows = [
    ['營收年增率', f.revenueGrowth, '營收與前一年度相比的增減。', 0, 0.20],
    ['營業利益率', f.operatingMargin, '每 100 元營收留下多少營業利益。', 0.10, 0.20],
    ['營業現金流占比', f.cashMargin, '營業活動產生的現金流占營收的比例。', 0.10, 0.20],
  ];
  return rows.filter(([, x], i) => Number.isFinite(x) && Math.abs(x) < Number.MAX_SAFE_INTEGER && (i > 0 || x >= -1))
    .map(([label, x, note, center, width]) => metric(label, signed(x), f.year + ' 年模擬數據，' + note, 10, edge(x - center, width)));
}

function longView(bars, financials) {
  const n = bars.length - 1, change = ret(bars, n);
  const annual = (1 + change) ** (252 / n) - 1;
  const periods = Math.floor(n / 63);
  let up = 0, flat = 0;
  for (let i = 0; i < periods; i++) {
    const end = bars.at(-1 - i * 63).close, start = bars.at(-1 - (i + 1) * 63).close;
    if (end > start) up++;
    if (end === start) flat++;
  }
  const {worst, current} = drawdown(bars);
  const financial = financialMetrics(financials, bars.at(-1).date);
  // Each available financial metric carries 10 points, with a minimum of two.
  // Scale price weights together when coverage is partial. Missing does not mean zero.
  const used = financial.length >= 2 ? financial : [];
  const priceUnits = 10 - used.length;
  const metrics = [
    metric('年化漲跌幅', signed(annual), '將過去 ' + n + ' 個交易日的股價變化換算成每年漲跌。', 3 * priceUnits, edge(annual, 0.30)),
    metric('上漲的季度', up + ' / ' + periods + ' 段', '從最近收盤往前，每 63 個交易日算一段。平盤給一半分數。',
      3 * priceUnits, 100 * (up + flat / 2) / periods),
    drop(worst, n, 2 * priceUnits, 0.50),
    metric('距離期間高點', signed(-current), '最新收盤價與這段期間最高收盤價的差距。', 2 * priceUnits, edge(-current, 0.35)),
    ...used,
  ];
  const risks = [];
  if (!used.length) risks.push('可用的年報資料不足，只看股價，無法判斷公司的獲利和現金流。');
  else if (used.length === 2) risks.push('模擬年報只有兩項可用指標，其餘項目未計分。');
  if (current >= 0.2) risks.push('最新收盤價仍比期間高點低 ' + percent(current) + '。');
  else if (worst >= 0.3) risks.push('股價曾從高點下跌 ' + percent(worst) + '，長期持有也可能遇到大幅回跌。');
  const weak = used.filter(m => m.score < 25);
  if (weak.length) risks.push('模擬年報中的' + weak.map(m => m.label + '為 ' + m.value).join('、') + '。');
  risks.push('評分未考慮股價是否合理，也未衡量負債。');
  const source = used.length ? '另計入 ' + financials.year + ' 年模擬財報的 ' + used.length + ' 項指標。' : '財報資料不足，只依股價評分。';
  return ready('長線', metrics, '近 ' + n + ' 個交易日' + movement(change) + '。每 63 日看一次，' + periods + ' 段中有 ' + up + ' 段上漲。' + source,
    risks, '下次財報公布後，比較營收、營業利益和營業現金流與去年同期的變化。', weak.length > 0 && change > 0.1);
}

export function analyzeSymbol(input) {
  const {ticker, bars, spy, financials} = input ?? {};
  const stock = typeof ticker === 'string' && /^[A-Z][A-Z0-9.-]{0,14}$/i.test(ticker) && Array.isArray(bars) ? bars : [];
  const asOf = stock.at(-1)?.date;
  const reference = Array.isArray(spy) && Number.isFinite(dayNumber(asOf))
    ? contiguous(spy.filter(b => typeof b?.date !== 'string' || b.date <= asOf)) : [];
  const preceding = new Map(reference.map((b, i) => [b.date, reference[i - 1]?.date]));
  const history = contiguous(stock, preceding);
  let aligned = 0;
  while (aligned < Math.min(history.length, reference.length, 150)
    && history.at(-1 - aligned).date === reference.at(-1 - aligned).date) aligned++;
  return {
    short: aligned >= 16 ? shortView(history, reference) : insufficient(16),
    medium: aligned >= 150 ? mediumView(history, reference) : insufficient(150),
    long: history.length >= 253 ? longView(history, financials) : insufficient(253, false),
  };
}
