/*!
 * EGA Analyzer — motore di calcolo acido-base / ventilatorio / ossigenazione
 * Versione 1.4.1 (2026-11, revisione trimestrale: nota sulla soglia PaCO₂ 40 / HCO₃⁻ 24, aggiornamento NaHCO₃) — Cimox44
 * Modulo UMD: usabile nel browser (window.EGA) e in Node (require).
 * Unità interne: mmHg, mmol/L (= mEq/L per ioni monovalenti), albumina g/dL,
 * glucosio mg/dL, BUN mg/dL, Hb g/dL, FiO2 frazione (0.21–1.0).
 */
(function (root, factory) {
  if (typeof module === 'object' && module.exports) module.exports = factory();
  else root.EGA = factory();
})(typeof self !== 'undefined' ? self : this, function () {
  'use strict';

  const VERSION = '1.4.1';
  const CONTENT_DATE = 'novembre 2026';

  // ---- Valori di riferimento (adulto, sangue arterioso, 37 °C) ----
  const REF = {
    pH: [7.35, 7.45], pHmid: 7.40,
    PaCO2: [35, 45], PaCO2n: 40,
    HCO3: [22, 26], HCO3n: 24,
    SBE: [-2, 2],
    AGn: 12, AGsd: 2,            // AG senza K: 12 ± 2 mmol/L
    AGnK: 16,                    // AG con K: 16 ± 2 mmol/L
    AlbN: 4.0,                   // g/dL
    Lact: 2.0,
    OsmGap: 10,
    PH2O: 47, RQ: 0.8
  };

  const kPa2mmHg = 7.50062;

  const r = (x, d = 1) => (x == null || !isFinite(x)) ? null : Math.round(x * Math.pow(10, d)) / Math.pow(10, d);
  const has = (x) => x !== null && x !== undefined && x !== '' && isFinite(x);
  const num = (v) => {
    if (v === '' || v == null) return null;
    const x = parseFloat(String(v).replace(',', '.'));
    return isFinite(x) ? x : null;
  };

  // ------------------------------------------------------------------
  // Formule di base (esportate anche singolarmente per trasparenza)
  // ------------------------------------------------------------------
  const F = {
    hFromPH: (pH) => Math.pow(10, 9 - pH),                              // nmol/L
    hco3HH: (pH, pco2) => 0.0307 * pco2 * Math.pow(10, pH - 6.1),        // Henderson-Hasselbalch
    pHfromHH: (hco3, pco2) => 6.1 + Math.log10(hco3 / (0.0307 * pco2)),
    hHenderson: (pco2, hco3) => 24 * pco2 / hco3,                        // [H+] = 24·PaCO2/HCO3
    sbeVanSlyke: (pH, hco3) => 0.93 * (hco3 - 24.4 + 14.83 * (pH - 7.4)), // CLSI C46-A2
    winter: (hco3) => 1.5 * hco3 + 8,                                    // ±2
    malkPCO2: (hco3) => 0.7 * hco3 + 20,                                 // ±5
    raAcuteHCO3: (pco2) => 24 + 0.1 * (pco2 - 40),
    raChronicHCO3: (pco2) => 24 + 0.35 * (pco2 - 40),
    ralkAcuteHCO3: (pco2) => 24 - 0.2 * (40 - pco2),
    ralkChronicHCO3: (pco2) => 24 - 0.4 * (40 - pco2),
    pHacuteResp: (pco2) => 7.40 - 0.008 * (pco2 - 40),
    pHchronicResp: (pco2) => 7.40 - 0.003 * (pco2 - 40),
    ag: (na, cl, hco3, k) => na + (has(k) ? k : 0) - cl - hco3,
    agAlb: (ag, albGdl) => ag + 2.5 * (REF.AlbN - albGdl),
    osmCalc: (na, gluMg, bunMg, etohMg) => 2 * na + (gluMg || 0) / 18 + (bunMg || 0) / 2.8 + (has(etohMg) ? etohMg / 3.7 : 0),
    naCorrKatz: (na, glu) => na + 1.6 * Math.max(0, glu - 100) / 100,
    naCorrHillier: (na, glu) => na + 2.4 * Math.max(0, glu - 100) / 100,
    uag: (una, uk, ucl) => una + uk - ucl,
    // Equazione dei gas alveolari completa
    PAO2: (fio2, patm, pco2, rq = REF.RQ) => fio2 * (patm - REF.PH2O) - pco2 * (fio2 + (1 - fio2) / rq),
    PAO2simple: (fio2, patm, pco2, rq = REF.RQ) => fio2 * (patm - REF.PH2O) - pco2 / rq,
    aaNormal: (age) => age / 4 + 4,
    pao2Age: (age) => 109 - 0.43 * age,   // Sorbini 1968 (supino, aria ambiente)
    cao2: (hb, sao2, po2) => 1.34 * hb * sao2 / 100 + 0.003 * po2,
    pbw: (sex, hcm) => (sex === 'F' ? 45.5 : 50) + 0.91 * (hcm - 152.4),
    ventRatio: (veL, pco2, pbw) => (veL * 1000 * pco2) / (pbw * 100 * 37.5),
    veTarget: (ve, pco2, target) => ve * pco2 / target,
    oi: (map, fio2, po2) => map * fio2 * 100 / po2,
    // Stewart / Fencl-Figge
    albCharge: (albGl, pH) => albGl * (0.123 * pH - 0.631),
    phosCharge: (phos, pH) => phos * (0.309 * pH - 0.469),
    hco3Deficit: (wt, target, hco3) => 0.5 * wt * (target - hco3),
    // Elettroliti
    clCorr: (cl, na) => cl * 140 / na,                                   // Cl⁻ corretto per Na (Fencl)
    tbwFrac: (sex, age) => { const old = has(age) && age >= 65; return sex === 'F' ? (old ? 0.45 : 0.5) : sex === 'M' ? (old ? 0.5 : 0.6) : 0.5; },
    freeWaterDeficit: (wt, frac, na) => wt * frac * (na / 140 - 1),      // Adrogué-Madias NEJM 2000
    beDeficit: (wt, sbe) => 0.3 * wt * Math.abs(sbe)
  };

  const LABEL = {
    MA: 'Acidosi metabolica', MAlk: 'Alcalosi metabolica',
    RA: 'Acidosi respiratoria', RAlk: 'Alcalosi respiratoria'
  };
  const isAcid = (c) => c === 'MA' || c === 'RA';
  const isResp = (c) => c === 'RA' || c === 'RAlk';

  // ------------------------------------------------------------------
  // Analisi principale
  // ------------------------------------------------------------------
  function analyze(raw, opts) {
    opts = opts || {};
    const I = {};
    for (const k in raw) I[k] = (typeof raw[k] === 'string' && !['chronicity', 'sex', 'sample', 'oxSupport', 'hxCOPD', 'hxOHS', 'hxNM', 'hxHome'].includes(k)) ? num(raw[k]) : raw[k];
    if (typeof I.useK === 'string') I.useK = I.useK === 'true';
    const venous = I.sample === 'ven';
    const out = {
      version: VERSION, ok: false, errors: [], warnings: [], notes: [],
      v: {}, disorders: [], compChecks: [], steps: [], etiologyKeys: [], actions: []
    };
    const W = (t) => out.warnings.push(t);

    const pH = I.pH, pco2 = I.pco2;
    let hco3 = I.hco3;

    // --- Validazione ---
    if (!has(pH)) out.errors.push('Inserire il pH.');
    if (!has(pco2)) out.errors.push('Inserire la PaCO₂.');
    if (has(pH) && (pH < 6.5 || pH > 8.0)) out.errors.push('pH fuori dal range fisiologicamente compatibile (6.50–8.00): verificare il dato.');
    if (has(pco2) && pco2 < 10 && pco2 > 0) out.errors.push(`PaCO₂ ${pco2} mmHg non plausibile: probabilmente il valore è in kPa → selezionare l'unità "kPa" (oppure moltiplicare × 7,5).`);
    else if (has(pco2) && (pco2 <= 0 || pco2 > 200)) out.errors.push('PaCO₂ fuori range (10–200 mmHg): verificare il dato e l\'unità di misura (kPa/mmHg).');
    if (has(hco3) && (hco3 < 2 || hco3 > 70)) out.errors.push('HCO₃⁻ fuori range (2–70 mmol/L).');
    if (out.errors.length) return out;
    if (pco2 < 15) W(`PaCO₂ ${pco2} mmHg: ipocapnia estrema, vicina al limite fisiologico del compenso. Verificare che il valore non sia in kPa.`);

    // Campi facoltativi: valori negativi o non plausibili vengono esclusi dal calcolo (con avviso)
    const BOUNDS = {
      be: [-40, 40, 'BE/SBE', 'mmol/L'], po2: [1, 800, 'PaO₂', 'mmHg'], spo2: [50, 100, 'SpO₂', '%'], sao2: [20, 100, 'SaO₂', '%'],
      lac: [0, 35, 'Lattati', 'mmol/L'], hb: [2, 25, 'Hb', 'g/dL'], na: [90, 200, 'Na⁺', 'mmol/L'], k: [1, 10, 'K⁺', 'mmol/L'],
      cl: [50, 160, 'Cl⁻', 'mmol/L'], alb: [0.5, 7, 'Albumina', 'g/dL'], ica: [0.2, 3, 'Ca²⁺ ionizzato', 'mmol/L'], mg: [0.1, 5, 'Mg²⁺', 'mmol/L'],
      phos: [0.1, 10, 'Fosfato', 'mmol/L'], agNormal: [0, 30, 'AG normale', 'mmol/L'], glu: [5, 3000, 'Glucosio', 'mg/dL'],
      urea: [1, 1000, 'Urea', 'mg/dL'], bun: [1, 500, 'BUN', 'mg/dL'], osmMeas: [150, 500, 'Osmolalità misurata', 'mOsm/kg'],
      etoh: [0, 1000, 'Etanolo', 'mg/dL'], uNa: [0, 400, 'Na⁺ urinario', 'mmol/L'], uK: [0, 300, 'K⁺ urinario', 'mmol/L'], uCl: [0, 400, 'Cl⁻ urinario', 'mmol/L'],
      age: [14, 120, 'Età', 'anni'], height: [100, 250, 'Altezza', 'cm'], weight: [20, 350, 'Peso', 'kg'], patm: [350, 800, 'P atmosferica', 'mmHg'],
      peep: [0, 30, 'PEEP', 'cmH₂O'], map: [1, 50, 'Paw media', 'cmH₂O'], etco2: [1, 150, 'EtCO₂', 'mmHg'], ve: [0.5, 40, 'VE', 'L/min'],
      pco2Target: [20, 100, 'PaCO₂ target', 'mmHg'], hco3Target: [10, 30, 'HCO₃⁻ target', 'mmol/L'], fio2: [0.21, 100, 'FiO₂', ''],
      pcvco2: [10, 200, 'PcvCO₂', 'mmHg'], scvo2: [10, 100, 'ScvO₂', '%'],
      prevPco2: [10, 200, 'PaCO₂ precedente', 'mmHg'], prevHco3: [2, 70, 'HCO₃⁻ precedente', 'mmol/L'], prevHours: [0, 2160, 'Intervallo dall\'EGA precedente', 'h']
    };
    for (const k in BOUNDS) {
      if (!has(I[k])) continue;
      const [lo, hi, lab, u] = BOUNDS[k];
      if (I[k] < lo || I[k] > hi) {
        if (k === 'alb' && I[k] >= 10 && I[k] <= 70) W(`Albumina ${I[k]} g/dL non plausibile: il valore sembra in g/L → selezionare l'unità "g/L". Correzione per albumina e Stewart non calcolati.`);
        else if (k === 'fio2') continue; // gestita nella sezione ossigenazione
        else W(`${lab} ${I[k]}${u ? ' ' + u : ''} fuori range plausibile (${lo}–${hi}): valore escluso dai calcoli.`);
        I[k] = null;
      }
    }
    if (venous) W('Campione VENOSO: pH e HCO₃⁻ sono utilizzabili per lo screening acido-base (pH venoso ≈ 0,03 più basso dell\'arterioso); la PvCO₂ non è intercambiabile con la PaCO₂ (concordanza ampia, mediamente +4–5 mmHg) e la PvO₂ non valuta l\'ossigenazione. Le formule di compenso sono validate su sangue arterioso: confermare con EGA arteriosa se la valutazione respiratoria è decisiva.');

    // --- Step 0: coerenza interna (Henderson) ---
    const H = F.hFromPH(pH);
    const hco3Calc = F.hco3HH(pH, pco2);
    out.v.H = r(H, 1);
    out.v.hco3Calc = r(hco3Calc, 1);
    if (!has(hco3)) {
      hco3 = hco3Calc; out.v.hco3Source = 'calcolato (Henderson-Hasselbalch)';
    } else {
      out.v.hco3Source = 'misurato/refertato';
      const diff = hco3 - hco3Calc;
      out.v.hco3Diff = r(diff, 1);
      out.v.consistency = Math.abs(diff) <= Math.max(2, 0.1 * hco3Calc) ? 'coerente' : 'incoerente';
      if (out.v.consistency === 'incoerente') {
        W(`Incoerenza interna: HCO₃⁻ inserito ${r(hco3, 1)} vs calcolato ${r(hco3Calc, 1)} mmol/L (Δ ${r(diff, 1)}). Possibile errore di trascrizione, campione venoso/misto, bolla d'aria o HCO₃⁻ standard al posto dell'attuale. L'interpretazione prosegue con il valore inserito.`);
      }
    }
    out.v.hco3 = r(hco3, 1);
    out.v.HHenderson = r(F.hHenderson(pco2, hco3), 1);

    let sbe = I.be;
    if (!has(sbe)) { sbe = F.sbeVanSlyke(pH, hco3); out.v.sbeSource = 'calcolato (Van Slyke, CLSI)'; }
    else out.v.sbeSource = 'inserito';
    out.v.sbe = r(sbe, 1);

    // --- Step 1: pH ---
    let phStatus = 'normale';
    if (pH < REF.pH[0]) phStatus = 'acidemia';
    else if (pH > REF.pH[1]) phStatus = 'alcalemia';
    out.phStatus = phStatus;
    let phSev = 'normale';
    if (pH < 7.10) phSev = 'acidemia critica (pericolo di vita)';
    else if (pH < 7.20) phSev = 'acidemia grave';
    else if (pH < 7.30) phSev = 'acidemia moderata';
    else if (pH < 7.35) phSev = 'acidemia lieve';
    else if (pH > 7.60) phSev = 'alcalemia critica (pericolo di vita)';
    else if (pH > 7.55) phSev = 'alcalemia grave';
    else if (pH > 7.50) phSev = 'alcalemia moderata';
    else if (pH > 7.45) phSev = 'alcalemia lieve';
    out.phSeverity = phSev;
    out.steps.push({ n: 1, t: 'pH', txt: `pH ${pH.toFixed(2)} → ${phStatus === 'normale' ? 'nel range (7.35–7.45)' : phStatus} — [H⁺] ${r(H, 1)} nmol/L. ${phSev !== 'normale' ? 'Gravità: ' + phSev + '.' : ''}` });

    // --- Step 2: disturbo primario ---
    const pco2Hi = pco2 > REF.PaCO2[1], pco2Lo = pco2 < REF.PaCO2[0];
    const hco3Lo = hco3 < REF.HCO3[0], hco3Hi = hco3 > REF.HCO3[1];
    let primary = [], primaryNote = '';
    const devM_acid = (24 - hco3) / 24, devR_acid = (pco2 - 40) / 40;

    if (phStatus === 'acidemia') {
      if (pco2Hi && hco3Lo) { primary = ['RA', 'MA']; primaryNote = 'Acidosi mista (respiratoria + metabolica): entrambe le componenti spingono verso l\'acidemia.'; }
      else if (hco3Lo) primary = ['MA'];
      else if (pco2Hi) primary = ['RA'];
      else { primary = devM_acid >= devR_acid ? ['MA'] : ['RA']; primaryNote = 'Variazioni minime di PaCO₂/HCO₃⁻: disturbo lieve o iniziale, attribuito alla componente con deviazione relativa maggiore.'; }
    } else if (phStatus === 'alcalemia') {
      if (pco2Lo && hco3Hi) { primary = ['RAlk', 'MAlk']; primaryNote = 'Alcalosi mista (respiratoria + metabolica): entrambe le componenti spingono verso l\'alcalemia.'; }
      else if (hco3Hi) primary = ['MAlk'];
      else if (pco2Lo) primary = ['RAlk'];
      else { primary = (-devM_acid) >= (-devR_acid) ? ['MAlk'] : ['RAlk']; primaryNote = 'Variazioni minime di PaCO₂/HCO₃⁻: disturbo lieve o iniziale.'; }
    } else {
      const abn = [];
      if (pco2Hi) abn.push('RA'); if (pco2Lo) abn.push('RAlk');
      if (hco3Lo) abn.push('MA'); if (hco3Hi) abn.push('MAlk');
      if (abn.length === 0) primary = [];
      else {
        const acidSide = pH < REF.pHmid, alkSide = pH > REF.pHmid;
        const consistent = abn.filter(c => (acidSide && isAcid(c)) || (alkSide && !isAcid(c)));
        if (abn.length === 2 && abn.every(isAcid)) { primary = abn; primaryNote = 'Pattern incoerente con pH normale (due componenti acidificanti): verificare il campione.'; }
        else if (abn.length === 2 && abn.every(c => !isAcid(c))) { primary = abn; primaryNote = 'Pattern incoerente con pH normale (due componenti alcalinizzanti): verificare il campione.'; }
        else if (consistent.length === 1) { primary = consistent; }
        else if (consistent.length === 0 && abn.length === 1) { primary = abn; primaryNote = 'Il pH è sul versante opposto rispetto all\'unica alterazione: considerare disturbo misto lieve.'; }
        else { primary = abn; primaryNote = 'pH = 7.40 con PaCO₂ e HCO₃⁻ alterati in senso opposto: impossibile stabilire quale sia primario → disturbo misto.'; }
      }
    }
    // v1.4.1: variabile "dall'altra parte" di 40 / 24 ma nel range → nessuna componente primaria
    // (gli algoritmi che confrontano PaCO₂ solo con 40 o HCO₃⁻ solo con 24 la classificano erroneamente come primaria)
    if (primary.length === 1 && !pco2Hi && !pco2Lo && (primary[0] === 'MA' || primary[0] === 'MAlk') && ((phStatus === 'alcalemia' && pco2 < REF.PaCO2n) || (phStatus === 'acidemia' && pco2 > REF.PaCO2n)))
      primaryNote = (primaryNote ? primaryNote + ' ' : '') + `PaCO₂ ${r(pco2, 1)} mmHg nel range 35–45: nessuna componente respiratoria primaria. Gli algoritmi che confrontano la PaCO₂ solo con 40 indicherebbero erroneamente ${phStatus === 'alcalemia' ? 'un\'alcalosi' : 'un\'acidosi'} respiratoria: lo scostamento di PaCO₂ (${r((pco2 - 40) / 40 * 100, 0)}%) è trascurabile rispetto a quello di HCO₃⁻ (${r((hco3 - 24) / 24 * 100, 0) > 0 ? '+' : ''}${r((hco3 - 24) / 24 * 100, 0)}%).`;
    if (primary.length === 1 && !hco3Hi && !hco3Lo && (primary[0] === 'RA' || primary[0] === 'RAlk') && ((phStatus === 'acidemia' && hco3 < REF.HCO3n) || (phStatus === 'alcalemia' && hco3 > REF.HCO3n)))
      primaryNote = (primaryNote ? primaryNote + ' ' : '') + `HCO₃⁻ ${r(hco3, 1)} mmol/L nel range 22–26: nessuna componente metabolica primaria (un confronto con il solo valore 24 la indicherebbe erroneamente); valutare comunque SBE e gap anionico.`;
    out.primary = primary;
    out.mixedPrimary = primary.length > 1;

    // --- Step 3: compenso (classificazione tradizionale + appropriatezza) ---
    let compStatus = null;
    const extra = []; // disturbi concomitanti dedotti
    const chron = I.chronicity || 'auto';
    let respAcuity = null;

    if (primary.length === 1) {
      const p = primary[0];
      let moved = false, opposite = false;
      // Metabolici: il compenso respiratorio inizia in minuti → si considera avviato se la PaCO₂
      // si è spostata di ≥ 3 mmHg da 40 nel verso del compenso (anche se ancora nel range 35–45).
      if (p === 'MA') { moved = pco2 <= REF.PaCO2n - 3; opposite = pco2Hi; }
      if (p === 'MAlk') { moved = pco2 >= REF.PaCO2n + 3; opposite = pco2Lo; }
      // Respiratori: compenso renale presente se HCO₃⁻ esce da 22–26 OPPURE se l'SBE si sposta oltre ±2
      // nel verso del compenso (criterio Copenhagen: l'SBE è indipendente dalla PaCO₂).
      if (p === 'RA') { moved = hco3Hi || sbe > REF.SBE[1]; opposite = hco3Lo; }
      if (p === 'RAlk') { moved = hco3Lo || sbe < REF.SBE[0]; opposite = hco3Hi; }
      if (opposite) compStatus = 'assente (variabile di compenso alterata in senso opposto → disturbo misto)';
      else if (!moved) compStatus = (phStatus === 'normale') ? 'disturbo lieve con pH nel range (compenso atteso minimo)' : 'non compensato';
      else if (phStatus === 'normale') compStatus = 'completamente compensato';
      else compStatus = 'parzialmente compensato';

      // appropriatezza
      if (p === 'MA') {
        const e = F.winter(hco3), lo = e - 2, hi = e + 2;
        const c = { forCode: 'MA', rule: 'Winter: PaCO₂ = 1.5·HCO₃⁻ + 8 ± 2', variable: 'PaCO₂', unit: 'mmHg', expected: r(e, 1), lo: r(lo, 1), hi: r(hi, 1), actual: r(pco2, 1) };
        if (pco2 > hi) { c.verdict = 'insufficiente'; c.extra = 'RA'; c.text = 'PaCO₂ superiore all\'atteso → acidosi respiratoria concomitante (ipoventilazione relativa, fatica muscolare, sedazione, impostazioni ventilatorie).'; }
        else if (pco2 < lo) { c.verdict = 'eccessivo'; c.extra = 'RAlk'; c.text = 'PaCO₂ inferiore all\'atteso → alcalosi respiratoria concomitante (sepsi, salicilati, ipossiemia, dolore, iperventilazione meccanica).'; }
        else { c.verdict = 'appropriato'; c.text = 'Compenso respiratorio appropriato.'; }
        c.alt = `Regole alternative: PaCO₂ ≈ ultime due cifre del pH (${Math.round((pH - 7) * 100)} mmHg, valida per pH 7.10–7.60); ΔPaCO₂ ≈ SBE (Copenhagen) → ${r(40 + sbe, 1)} mmHg.`;
        if (hco3 < 6) c.alt += ' Limite fisiologico del compenso: PaCO₂ minima ~10–15 mmHg.';
        out.compChecks.push(c); if (c.extra) extra.push(c.extra);
        if (c.verdict === 'appropriato' && !opposite) compStatus = (40 - pco2) >= 1 ? (phStatus === 'normale' ? 'completamente compensato' : 'parzialmente compensato') : 'compenso atteso minimo (disturbo lieve)';
      }
      if (p === 'MAlk') {
        const e = F.malkPCO2(hco3), lo = e - 5, hi = e + 5;
        const c = { forCode: 'MAlk', rule: 'PaCO₂ = 0.7·HCO₃⁻ + 20 ± 5', variable: 'PaCO₂', unit: 'mmHg', expected: r(e, 1), lo: r(lo, 1), hi: r(hi, 1), actual: r(pco2, 1) };
        if (pco2 > hi) { c.verdict = 'eccessivo'; c.extra = 'RA'; c.text = 'PaCO₂ superiore all\'atteso → acidosi respiratoria concomitante.'; }
        else if (pco2 < lo) { c.verdict = 'insufficiente'; c.extra = 'RAlk'; c.text = 'PaCO₂ inferiore all\'atteso → alcalosi respiratoria concomitante.'; }
        else { c.verdict = 'appropriato'; c.text = 'Compenso respiratorio appropriato (ipoventilazione compensatoria).'; }
        c.alt = `Alternative: PaCO₂ ≈ 40 + 0.6·SBE (Copenhagen) → ${r(40 + 0.6 * sbe, 1)} mmHg; PaCO₂ ≈ ultime due cifre del pH. Il compenso raramente supera PaCO₂ 55–60 mmHg (ipossiemia limita l'ipoventilazione).`;
        out.compChecks.push(c); if (c.extra) extra.push(c.extra);
        if (c.verdict === 'appropriato' && !opposite) compStatus = (pco2 - 40) >= 1 ? (phStatus === 'normale' ? 'completamente compensato' : 'parzialmente compensato') : 'compenso atteso minimo (disturbo lieve)';
      }
      if (p === 'RA' || p === 'RAlk') {
        const acute = p === 'RA' ? F.raAcuteHCO3(pco2) : F.ralkAcuteHCO3(pco2);
        const chronic = p === 'RA' ? F.raChronicHCO3(pco2) : F.ralkChronicHCO3(pco2);
        const tol = 2;
        const aLo = acute - tol, aHi = acute + tol, cLo = chronic - tol, cHi = chronic + tol;
        const c = {
          forCode: p, variable: 'HCO₃⁻', unit: 'mmol/L', actual: r(hco3, 1),
          rule: p === 'RA' ? 'Acuta: ΔHCO₃⁻ = 0.1·ΔPaCO₂ · Cronica: ΔHCO₃⁻ = 0.35·ΔPaCO₂ (± 2)' : 'Acuta: ΔHCO₃⁻ = 0.2·ΔPaCO₂ · Cronica: ΔHCO₃⁻ = 0.4·ΔPaCO₂ (± 2)',
          acute: r(acute, 1), chronic: r(chronic, 1),
          pHacute: r(F.pHacuteResp(pco2), 2), pHchronic: r(F.pHchronicResp(pco2), 2)
        };
        // Per RA: acuto (basso) < cronico (alto); per RAlk: acuto (alto) > cronico (basso)
        const minE = Math.min(aLo, cLo), maxE = Math.max(aHi, cHi);
        const metHigh = 'MAlk', metLow = 'MA';
        let mode = chron;
        if (mode === 'acute') { c.expected = r(acute, 1); c.lo = r(aLo, 1); c.hi = r(aHi, 1); respAcuity = 'acuta'; }
        else if (mode === 'chronic') { c.expected = r(chronic, 1); c.lo = r(cLo, 1); c.hi = r(cHi, 1); respAcuity = 'cronica'; }
        if (mode === 'acute' || mode === 'chronic') {
          if (hco3 > c.hi) { c.verdict = 'fuori range (alto)'; c.extra = metHigh; c.text = 'HCO₃⁻ superiore all\'atteso → alcalosi metabolica concomitante.'; }
          else if (hco3 < c.lo) { c.verdict = 'fuori range (basso)'; c.extra = metLow; c.text = 'HCO₃⁻ inferiore all\'atteso → acidosi metabolica concomitante.'; }
          else { c.verdict = 'appropriato'; c.text = `Compenso metabolico appropriato per forma ${respAcuity}.`; }
        } else {
          // auto: deduzione della cronicità dal bicarbonato
          c.lo = r(minE, 1); c.hi = r(maxE, 1); c.expected = `${r(acute, 1)} (acuta) – ${r(chronic, 1)} (cronica)`;
          const inA = hco3 >= aLo && hco3 <= aHi, inC = hco3 >= cLo && hco3 <= cHi;
          if (inA && inC) {
            const dA = Math.abs(hco3 - acute), dC = Math.abs(hco3 - chronic);
            c.verdict = 'appropriato';
            if (Math.abs(dA - dC) < 1) { respAcuity = 'acuta/cronica non distinguibile'; c.text = 'HCO₃⁻ compatibile sia con forma acuta sia cronica (ΔPaCO₂ modesta): decide la clinica.'; }
            else if (dC < dA) { respAcuity = 'cronica'; c.text = 'HCO₃⁻ più vicino all\'atteso CRONICO (range sovrapposti: confermare con anamnesi).'; }
            else { respAcuity = 'acuta'; c.text = 'HCO₃⁻ più vicino all\'atteso ACUTO (range sovrapposti: confermare con anamnesi).'; }
          }
          else if (inA) { respAcuity = 'acuta'; c.verdict = 'appropriato'; c.text = 'HCO₃⁻ compatibile con forma ACUTA (tamponamento non bicarbonato, < 24–48 h).'; }
          else if (inC) { respAcuity = 'cronica'; c.verdict = 'appropriato'; c.text = 'HCO₃⁻ compatibile con forma CRONICA (compenso renale completato, > 3–5 giorni).'; }
          else if (hco3 > Math.min(aHi, cHi) && hco3 < Math.max(aLo, cLo)) { respAcuity = 'acuta su cronica / in evoluzione'; c.verdict = 'intermedio'; c.text = 'HCO₃⁻ intermedio tra atteso acuto e cronico: forma in evoluzione (24–72 h), acuta su cronica, oppure disturbo metabolico associato.'; }
          else if (hco3 > maxE) { respAcuity = p === 'RA' ? 'cronica' : 'acuta'; c.verdict = 'fuori range (alto)'; c.extra = metHigh; c.text = 'HCO₃⁻ superiore anche al massimo atteso → alcalosi metabolica concomitante.'; }
          else { respAcuity = p === 'RA' ? 'acuta' : 'cronica'; c.verdict = 'fuori range (basso)'; c.extra = metLow; c.text = 'HCO₃⁻ inferiore anche al minimo atteso → acidosi metabolica concomitante.'; }
        }
        if (p === 'RA' && hco3 > 45) c.text += ' Nota: compenso renale massimo ~45 mmol/L; valori superiori indicano alcalosi metabolica associata.';
        if (p === 'RAlk' && hco3 < 12) c.text += ' Nota: compenso renale minimo ~12–15 mmol/L.';
        c.alt = `pH atteso: acuta ${c.pHacute}, cronica ${c.pHchronic} (regole 0.008 / 0.003). Copenhagen: acuta → SBE invariato (≈0); cronica → SBE ≈ 0.4·ΔPaCO₂ = ${r(0.4 * (pco2 - 40), 1)} mmol/L (attuale ${r(sbe, 1)}).`;
        if (!hco3Hi && !hco3Lo && ((p === 'RA' && sbe > REF.SBE[1]) || (p === 'RAlk' && sbe < REF.SBE[0]))) c.text += ` HCO₃⁻ ancora nel range 22–26 ma SBE ${r(sbe, 1)} mmol/L già spostato nel verso del compenso: compenso renale avviato (forma subacuta/cronica) oppure lieve componente metabolica associata.`;
        out.compChecks.push(c); if (c.extra) extra.push(c.extra);
      }
    } else if (primary.length === 2) {
      compStatus = 'non applicabile (disturbo misto)';
      if (primary.includes('MA') && primary.includes('RA')) {
        const e = F.winter(hco3);
        out.compChecks.push({ forCode: 'MA', rule: 'Winter: PaCO₂ = 1.5·HCO₃⁻ + 8 ± 2', variable: 'PaCO₂', unit: 'mmHg', expected: r(e, 1), lo: r(e - 2, 1), hi: r(e + 2, 1), actual: r(pco2, 1), verdict: 'insufficiente', text: `PaCO₂ ${r(pco2, 1)} vs attesa ${r(e - 2, 1)}–${r(e + 2, 1)} mmHg: componente respiratoria primaria che impedisce il compenso.` });
      }
      if (primary.includes('MAlk') && primary.includes('RAlk')) {
        const e = F.malkPCO2(hco3);
        out.compChecks.push({ forCode: 'MAlk', rule: 'PaCO₂ = 0.7·HCO₃⁻ + 20 ± 5', variable: 'PaCO₂', unit: 'mmHg', expected: r(e, 1), lo: r(e - 5, 1), hi: r(e + 5, 1), actual: r(pco2, 1), verdict: 'insufficiente', text: 'PaCO₂ inferiore all\'atteso: componente respiratoria primaria alcalinizzante.' });
      }
    }
    // --- Diagnosi differenziale acuta / cronica / acuta su cronica (v1.4.0) ---
    // 1) EGA precedente (metodo più affidabile)  2) concordanza di HCO₃⁻, pH e SBE  3) anamnesi
    const hx = [['hxCOPD', 'BPCO'], ['hxOHS', 'obesità-ipoventilazione / OSAS'], ['hxNM', 'malattia neuromuscolare o della gabbia toracica'], ['hxHome', 'NIV od O₂ domiciliari']].filter(([k]) => I[k] === true || I[k] === 'true').map(([, l]) => l);
    const cx = { hx, method: null };
    let baselineExpHCO3 = null;
    if (has(I.prevPco2) && has(I.prevHco3)) {
      const pp = I.prevPco2, ph0 = I.prevHco3, hrs = has(I.prevHours) ? I.prevHours : null;
      const basalChronicHyper = pp > 45 && ph0 >= F.raChronicHCO3(pp) - 2;
      const basalChronicHypo = pp < 35 && ph0 <= F.ralkChronicHCO3(pp) + 2;
      const basal = pp > 45 ? (basalChronicHyper ? 'ipercapnia cronica compensata' : 'ipercapnia non compensata (acuta)') : pp < 35 ? (basalChronicHypo ? 'ipocapnia cronica compensata' : 'ipocapnia acuta') : 'normocapnia';
      const dP = pco2 - pp, dH = hco3 - ph0;
      const b = { prevPco2: r(pp, 1), prevHco3: r(ph0, 1), hours: hrs, basal, dP: r(dP, 1), dH: r(dH, 1) };
      let verdict, met = null, txt;
      if (Math.abs(dP) < 5) {
        if (Math.abs(dH) > 3) { met = dH > 0 ? 'MAlk' : 'MA'; verdict = basalChronicHyper ? 'cronica (invariata)' : 'invariata'; txt = `PaCO₂ invariata (Δ ${r(dP, 1)} mmHg) ma HCO₃⁻ variato di ${r(dH, 1)} mmol/L → nuova componente metabolica (${met === 'MAlk' ? 'alcalosi' : 'acidosi'} metabolica).`; }
        else { verdict = (basalChronicHyper || basalChronicHypo) ? 'cronica (stabile rispetto all\'EGA precedente)' : 'invariata rispetto all\'EGA precedente'; txt = `PaCO₂ e HCO₃⁻ sovrapponibili all'EGA precedente (basale: ${basal}).`; }
        if (basalChronicHyper || basalChronicHypo) baselineExpHCO3 = ph0;
      } else {
        const kA = dP > 0 ? 0.1 : 0.2, kC = dP > 0 ? 0.35 : 0.4;
        const expA = ph0 + kA * dP, expC = ph0 + kC * dP;
        b.expAcute = r(expA, 1); b.expChronic = r(expC, 1);
        const inA = Math.abs(hco3 - expA) <= 2, inC = Math.abs(hco3 - expC) <= 2;
        const lo = Math.min(expA, expC) - 2, hi = Math.max(expA, expC) + 2;
        const onChronic = dP > 0 && basalChronicHyper;
        const acuteLab = onChronic ? 'acuta su cronica' : (dP < 0 && basalChronicHyper ? 'riduzione acuta della PaCO₂ in ipercapnico cronico' : 'acuta');
        if (hco3 > hi || hco3 < lo) {
          met = hco3 > hi ? 'MAlk' : 'MA';
          verdict = (met === 'MAlk' && dP < 0 && basalChronicHyper) ? 'alcalosi metabolica post-ipercapnica' : acuteLab + ' + componente metabolica';
          txt = `HCO₃⁻ ${r(hco3, 1)} fuori dagli attesi calcolati dall'EGA precedente (acuto ${r(expA, 1)}, cronico ${r(expC, 1)} ± 2) → ${met === 'MAlk' ? 'alcalosi' : 'acidosi'} metabolica associata` + (verdict.startsWith('alcalosi metabolica post') ? ': il rene non ha ancora eliminato l\'HCO₃⁻ trattenuto durante l\'ipercapnia cronica (ridurre la ventilazione gradualmente; Cl⁻ e K⁺; acetazolamide se necessario).' : '.');
          baselineExpHCO3 = hrs != null && hrs >= 72 ? expC : expA;
        } else if (hrs != null && hrs < 24) {
          verdict = inA ? acuteLab : 'variazione rapida dell\'HCO₃⁻ non spiegata dal solo tamponamento (< 24 h): sospettare componente metabolica';
          if (!inA) met = hco3 > expA ? 'MAlk' : 'MA';
          txt = `Intervallo ${hrs} h (< 24 h): atteso il solo tamponamento acuto → HCO₃⁻ atteso ${r(expA, 1)} ± 2 (misurato ${r(hco3, 1)}).`;
          baselineExpHCO3 = expA;
        } else if (inA && !inC) { verdict = acuteLab; txt = `HCO₃⁻ coerente con variazione ACUTA rispetto all'EGA precedente (atteso ${r(expA, 1)} ± 2).`; baselineExpHCO3 = expA; }
        else if (inC && !inA) { verdict = onChronic ? 'cronica (riacutizzazione con compenso già completato)' : 'cronica / compenso renale completato'; txt = `HCO₃⁻ coerente con compenso renale COMPLETATO rispetto all'EGA precedente (atteso ${r(expC, 1)} ± 2)` + (hrs != null && hrs < 72 ? ` — ma l'intervallo (${hrs} h) è breve per un compenso completo: verificare.` : '.'); baselineExpHCO3 = expC; }
        else if (inA && inC) { const near = Math.abs(hco3 - expA) <= Math.abs(hco3 - expC); verdict = near ? acuteLab : 'subacuta / in evoluzione'; txt = `HCO₃⁻ compatibile con entrambi gli attesi (acuto ${r(expA, 1)}, cronico ${r(expC, 1)}): più vicino al ${near ? 'acuto' : 'cronico'}.`; baselineExpHCO3 = near ? expA : expC; }
        else { verdict = 'subacuta / in evoluzione (24–72 h)'; txt = `HCO₃⁻ intermedio tra atteso acuto (${r(expA, 1)}) e cronico (${r(expC, 1)}): compenso renale in corso.`; baselineExpHCO3 = hco3; }
      }
      b.verdict = verdict; b.text = txt; b.met = met;
      b.reliability = hrs != null ? 'alta' : 'moderata-alta (indicare l\'intervallo in ore)';
      cx.baseline = b; cx.method = 'EGA precedente';
      if (met && primary.length === 1 && !primary.includes(met) && !extra.includes(met)) extra.push(met);
    }
    if (primary.length === 1 && isResp(primary[0])) {
      const p = primary[0], dP = pco2 - REF.PaCO2n;
      const a = p === 'RA' ? F.raAcuteHCO3(pco2) : F.ralkAcuteHCO3(pco2), c = p === 'RA' ? F.raChronicHCO3(pco2) : F.ralkChronicHCO3(pco2);
      const clip = (t) => Math.max(0, Math.min(1, t));
      const pos = (x, xa, xc) => Math.abs(xc - xa) < 1e-9 ? 0.5 : clip((x - xa) / (xc - xa));
      const idx = [
        { k: 'HCO₃⁻', acute: r(a, 1), chronic: r(c, 1), actual: r(hco3, 1), t: pos(hco3, a, c) },
        { k: 'pH', acute: r(F.pHacuteResp(pco2), 2), chronic: r(F.pHchronicResp(pco2), 2), actual: r(pH, 2), t: pos(pH, F.pHacuteResp(pco2), F.pHchronicResp(pco2)) },
        { k: 'SBE (Copenhagen)', acute: 0, chronic: r(0.4 * dP, 1), actual: r(sbe, 1), t: pos(sbe, 0, 0.4 * dP) }
      ];
      idx.forEach(i => { i.t = r(i.t, 2); i.lean = i.t < 0.4 ? 'acuta' : i.t > 0.6 ? 'cronica' : 'intermedio'; });
      const score = idx.reduce((s, i) => s + i.t, 0) / idx.length;
      const sep = Math.abs(c - a); // separazione tra attesi (mmol/L)
      let rel = sep > 4 ? 'alta' : sep >= 2 ? 'moderata' : 'bassa';
      const conf = [];
      if (venous) conf.push('campione venoso');
      if (has(I.na) && has(I.cl)) { const cc = F.clCorr(I.cl, I.na); if (cc > 106 || cc < 98) conf.push(`Cl⁻ corretto ${r(cc, 1)} (alterazione del SID: sposta HCO₃⁻/SBE indipendentemente dalla PaCO₂)`); }
      if (has(I.alb) && I.alb < 3) conf.push(`albumina ${I.alb} g/dL (alcalosi ipoalbuminemica)`);
      if (extra.some(x => x === 'MA' || x === 'MAlk')) conf.push('disturbo metabolico associato');
      if (conf.length && rel !== 'bassa') rel = rel === 'alta' ? 'moderata' : 'bassa';
      let verdict = score < 0.33 ? 'acuta' : score > 0.67 ? 'cronica' : 'subacuta / in evoluzione (o acuta su cronica)';
      const leanTxt = score < 0.5 ? 'acuta' : 'subacuta/cronica';
      const nMid = idx.filter(i => i.lean === 'intermedio').length;
      const nLean = idx.filter(i => i.lean === (score < 0.5 ? 'acuta' : 'cronica')).length + '/3' + (nMid ? `, ${nMid} intermedi${nMid > 1 ? '' : 'o'}` : '');
      let concl;
      if (rel === 'bassa') {
        concl = `Non distinguibile con un solo EGA: gli attesi acuto e cronico differiscono di ${r(sep, 1)} mmol/L (< tolleranza ± 2${conf.length ? ', con fattori confondenti' : ''}). Orientamento: ${leanTxt} (indici: ${nLean}).`;
        if (hx.length && score >= 0.5) { verdict = 'probabilmente cronica'; concl += ` Anamnesi compatibile (${hx.join(', ')}): compenso cronico preesistente probabile.`; }
        else if (hx.length) concl += ` Anamnesi (${hx.join(', ')}) suggerisce ipercapnia cronica di base: possibile acuta su cronica.`;
        else verdict = 'non distinguibile';
        concl += ' Per una diagnosi affidabile inserire un EGA precedente.';
      } else {
        concl = `Indici orientati verso forma ${verdict} (${nLean}) con affidabilità ${rel}.` + (hx.length ? ` Anamnesi: ${hx.join(', ')}${score < 0.5 ? ' → considerare acuta su cronica.' : '.'}` : '');
      }
      cx.score = { indices: idx, score: r(score, 2), sep: r(sep, 1), reliability: rel, confounders: conf, verdict, text: concl };
      if (!cx.method) cx.method = 'concordanza HCO₃⁻ / pH / SBE' + (hx.length ? ' + anamnesi' : '');
    }
    // Aggiorna la cronicità del disturbo respiratorio (solo in modalità automatica)
    if (chron === 'auto' && primary.length === 1 && isResp(primary[0])) {
      if (cx.baseline) respAcuity = cx.baseline.verdict.replace(' + componente metabolica', '');
      else if (cx.score && /non distinguibile|in evoluzione/.test(respAcuity || '')) {
        if (cx.score.verdict === 'probabilmente cronica') respAcuity = 'probabilmente cronica (anamnesi + indici)';
        else if (cx.score.reliability !== 'bassa') respAcuity = cx.score.verdict;
      }
    }
    if (cx.method) out.chron = cx;
    out.baselineExpHCO3 = baselineExpHCO3;

    if (/^(acuta$|acuta su|riduzione acuta)/.test(respAcuity || '') && compStatus === 'completamente compensato' && !hco3Hi && !hco3Lo) compStatus = 'disturbo lieve con pH nel range (compenso atteso minimo)';
    // Se l'analisi del compenso rivela un secondo disturbo, la classificazione tradizionale non è applicabile
    if (primary.length === 1 && extra.length && !/^assente/.test(compStatus || '')) compStatus = 'non appropriato → disturbo misto';
    out.compStatus = compStatus;
    out.respAcuity = respAcuity;

    // --- Step 4: gap anionico ---
    const kUsed = !!(I.useK && has(I.k));
    const agN = has(I.agNormal) ? I.agNormal : (kUsed ? REF.AGnK : REF.AGn);
    const agHi = agN + REF.AGsd; // soglia "elevato"
    let agInfo = null;
    if (has(I.na) && has(I.cl)) {
      const ag = F.ag(I.na, I.cl, hco3, kUsed ? I.k : null);
      if (I.useK && !has(I.k)) W('"Includi K⁺" selezionato ma K⁺ non inserito: AG calcolato senza K⁺ (normale 12 ± 2).');
      const agc = has(I.alb) ? F.agAlb(ag, I.alb) : null;
      const agUse = has(agc) ? agc : ag;
      agInfo = { ag: r(ag, 1), agc: r(agc, 1), use: r(agUse, 1), normal: agN, upper: agHi, withK: kUsed };
      agInfo.status = agUse > agHi ? 'elevato' : (agUse < agN - 6 ? 'basso' : 'normale');
      if (agUse > agN && agUse <= agHi) agInfo.status = 'ai limiti superiori';
      if (agInfo.status === 'normale' && !has(agc) && agUse < agN - REF.AGsd) agInfo.status = 'ai limiti inferiori';
      if (has(agc) && ag <= agHi && agc > agHi) { agInfo.masked = true; W(`Gap anionico apparentemente normale (${r(ag, 1)}) ma corretto per albumina = ${r(agc, 1)} mmol/L: HAGMA mascherata dall'ipoalbuminemia.`); }
      if (agInfo.status === 'basso') W((has(agc) ? 'Gap anionico basso anche dopo correzione per albumina' : 'Gap anionico basso') + ': considerare ' + (has(agc) ? '' : 'ipoalbuminemia, ') + 'paraproteinemia (mieloma IgG), ipercalcemia/ipermagnesiemia, intossicazione da litio o bromuri, errore di laboratorio (ipercloremia spuria).');
      if (!has(agc) && agInfo.status === 'ai limiti inferiori') W(`Gap anionico ${r(ag, 1)} sotto il limite inferiore (${agN - REF.AGsd}): nel paziente critico la causa più frequente è l'ipoalbuminemia → inserire l'albumina (corregge l'AG e attiva l'analisi di Stewart).`);
      if (!has(I.alb)) out.notes.push('Albumina non inserita: AG non corretto. Nel paziente critico l\'ipoalbuminemia è la regola e può mascherare una HAGMA (−2.5 mmol/L di AG per ogni g/dL di albumina persa).');
      out.ag = agInfo;
    }

    // Classificazione del MA e delta-delta
    // Il Δ/Δ si interpreta SOLO se è presente un'acidosi metabolica (da compenso o da AG elevato).
    // Bicarbonato di base: 24, oppure l'HCO₃⁻ atteso dal compenso se il primario è respiratorio.
    const maPresent = primary.includes('MA') || extra.includes('MA') || (agInfo && agInfo.status === 'elevato');
    let delta = null;
    if (agInfo) {
      let baseHCO3 = REF.HCO3n, baseNote = '';
      if (primary.length === 1 && isResp(primary[0]) && out.compChecks[0]) {
        const cc = out.compChecks[0];
        if (respAcuity === 'cronica') { baseHCO3 = cc.chronic; baseNote = 'HCO₃⁻ di base = atteso per compenso cronico'; }
        else if (respAcuity === 'acuta') { baseHCO3 = cc.acute; baseNote = 'HCO₃⁻ di base = atteso per compenso acuto'; }
      }
      if (has(baselineExpHCO3)) { baseHCO3 = baselineExpHCO3; baseNote = 'HCO₃⁻ di base = atteso calcolato dall\'EGA precedente'; }
      const dAG = agInfo.use - agN;
      const dHCO3 = baseHCO3 - hco3;
      const corrHCO3 = hco3 + dAG;
      delta = { dAG: r(dAG, 1), dHCO3: r(dHCO3, 1), corrHCO3: r(corrHCO3, 1), base: r(baseHCO3, 1), baseNote, applicable: !!maPresent };
      if (maPresent && dHCO3 > 1) {
        const ratio = dAG / dHCO3;
        delta.ratio = r(ratio, 2);
        const agHigh = agInfo.status === 'elevato';
        if (ratio < 0.4) delta.interp = agHigh ? 'NAGMA prevalente con componente HAGMA associata (AG elevato ma ΔAG molto inferiore a ΔHCO₃⁻).' : 'Acidosi metabolica ipercloremica a gap normale (NAGMA) pura.';
        else if (ratio < 0.8) delta.interp = 'HAGMA + NAGMA associate (oppure acidosi dell\'insufficienza renale, in cui coesistono le due componenti).';
        else if (ratio <= 2.0) delta.interp = 'HAGMA pura (≈1 nella chetoacidosi per perdita urinaria di chetoni; ≈1.6 nell\'acidosi lattica).';
        else delta.interp = 'HAGMA + alcalosi metabolica concomitante (oppure HCO₃⁻ basale elevato da acidosi respiratoria cronica non riconosciuta).';
      } else if (maPresent && agInfo.status === 'elevato') {
        delta.interp = 'Gap elevato con HCO₃⁻ normale/alto: HAGMA mascherata da alcalosi metabolica (o respiratoria cronica compensata) — tipico triplo disturbo.';
      } else if (!maPresent && dHCO3 > 1) {
        delta.naNote = 'Δ/Δ non applicabile: nessuna acidosi metabolica; la riduzione di HCO₃⁻ è spiegata dal compenso respiratorio.';
      }
      if (maPresent) {
        const lo = baseHCO3 - 2, hi = baseHCO3 + 2;
        delta.corrInterp = corrHCO3 > hi ? `HCO₃⁻ corretto ${r(corrHCO3, 1)} > ${r(hi, 1)} → alcalosi metabolica associata.` : (corrHCO3 < lo ? `HCO₃⁻ corretto ${r(corrHCO3, 1)} < ${r(lo, 1)} → acidosi metabolica a gap normale associata.` : `HCO₃⁻ corretto ${r(corrHCO3, 1)} (${r(lo, 1)}–${r(hi, 1)}): nessun disturbo metabolico aggiuntivo.`);
        delta.corrHigh = corrHCO3 > hi;
      }
      out.delta = delta;
    }

    // --- Step 5: gap osmolare, sodio corretto, urine, lattati ---
    if (has(I.na) && has(I.glu)) {
      out.naCorr = { katz: r(F.naCorrKatz(I.na, I.glu), 1), hillier: r(F.naCorrHillier(I.na, I.glu), 1) };
    }
    let bun = null;
    if (has(I.bun)) bun = I.bun; else if (has(I.urea)) bun = I.urea / 2.14;
    if (has(I.na) && has(I.glu) && has(bun)) {
      const oc = F.osmCalc(I.na, I.glu, bun, I.etoh);
      out.osm = { calc: r(oc, 1), bun: r(bun, 1) };
      if (has(I.osmMeas)) {
        const og = I.osmMeas - oc;
        out.osm.meas = I.osmMeas; out.osm.gap = r(og, 1);
        out.osm.interp = og > 20 ? 'Gap osmolare marcatamente elevato (>20): fortemente sospetto per alcoli tossici (metanolo, glicole etilenico, glicole propilenico, isopropanolo).'
          : og > 10 ? 'Gap osmolare elevato (>10): alcoli tossici, etanolo non dosato, mannitolo, glicerolo, chetoacidosi/acidosi lattica gravi, IRC.' : 'Gap osmolare normale (≤10).';
      }
    }
    if (has(I.uNa) && has(I.uK) && has(I.uCl)) {
      const u = F.uag(I.uNa, I.uK, I.uCl);
      out.uag = { value: r(u, 1) };
      out.uag.interp = u < 0 ? 'UAG negativo: escrezione di NH₄⁺ conservata → causa extrarenale (diarrea, fistole, derivazioni urinarie, carico di NaCl/HCl).'
        : 'UAG positivo: ridotta escrezione di NH₄⁺ → acidosi tubulare renale (distale tipo 1, tipo 4 iporeninemico/ipoaldosteronismo), IRC.';
      out.uag.caveat = 'Inaffidabile se Na urinario < 20 mmol/L (ipovolemia), chetonuria, ippurato (toluene), penicilline ad alte dosi.';
    }
    if (has(I.uCl)) {
      out.uCl = { value: I.uCl, interp: I.uCl < 20 ? 'Cl urinario < 20 mmol/L: alcalosi metabolica CLORO-RESPONSIVA (vomito, aspirazione SNG, diuretici pregressi, post-ipercapnica).' : 'Cl urinario > 20 mmol/L: alcalosi CLORO-RESISTENTE (eccesso di mineralcorticoidi, diuretici in atto, Bartter/Gitelman, ipoK/ipoMg grave).' };
    }
    if (has(I.lac)) {
      out.lac = { value: I.lac, interp: I.lac >= 4 ? 'Iperlattatemia grave (≥4 mmol/L): ipoperfusione/shock (tipo A) o cause tipo B; prognosticamente sfavorevole.' : I.lac > 2 ? 'Iperlattatemia (>2 mmol/L).' : 'Lattati nella norma.' };
    }

    // --- Elettroliti: range, gravità, Cl⁻ corretto, deficit di acqua libera ---
    const ly = [];
    const L = (code, label, val, unit, ref, status, sev, txt) => ly.push({ code, label, value: r(val, code === 'ica' || code === 'mg' || code === 'phos' ? 2 : 1), unit, ref, status, sev, txt: txt || '' });
    if (has(I.na)) {
      const na = I.na;
      if (na > 145) L('na', 'Na⁺', na, 'mmol/L', '135–145', 'Ipernatriemia', na >= 160 ? 'grave' : na >= 150 ? 'moderata' : 'lieve',
        'Deficit di acqua libera (perdite insensibili/renali, diabete insipido, diuretici osmotici, apporto ipertonico: NaHCO₃, NaCl 3%, antibiotici sodici). Valutare volemia, diuresi e osmolalità urinaria.');
      else if (na < 135) L('na', 'Na⁺', na, 'mmol/L', '135–145', 'Iponatriemia', na < 125 ? 'grave' : na < 130 ? 'moderata' : 'lieve',
        'Valutare osmolalità plasmatica, volemia, Na⁺ e osmolalità urinarie; correzione ≤ 8–10 mmol/L/24 h (rischio di demielinizzazione osmotica).');
      else L('na', 'Na⁺', na, 'mmol/L', '135–145', 'normale', '', '');
    }
    if (has(I.k)) {
      const k = I.k;
      if (k > 5.0) L('k', 'K⁺', k, 'mmol/L', '3,5–5,0', 'Iperkaliemia', k >= 6.5 ? 'grave' : k >= 6.0 ? 'moderata' : 'lieve', 'Escludere emolisi; ECG. L\'acidemia sposta K⁺ fuori dalle cellule.');
      else if (k < 3.5) L('k', 'K⁺', k, 'mmol/L', '3,5–5,0', 'Ipokaliemia', k < 2.5 ? 'grave' : k < 3.0 ? 'moderata' : 'lieve', 'Rischio aritmico (soprattutto post-cardiochirurgia: target spesso 4,0–5,0). Mantiene l\'alcalosi metabolica; correggere Mg²⁺.');
      else L('k', 'K⁺', k, 'mmol/L', '3,5–5,0', 'normale', '', '');
    }
    if (has(I.cl)) {
      const cl = I.cl;
      const st = cl > 106 ? 'Ipercloremia' : cl < 98 ? 'Ipocloremia' : 'normale';
      let txt = '';
      if (has(I.na)) {
        const cc = F.clCorr(cl, I.na);
        out.clCorr = r(cc, 1);
        txt = `Cl⁻ corretto per Na⁺ (Cl × 140/Na) = ${r(cc, 1)} mmol/L → ` + (cc > 106 ? 'ipercloremia REALE (eccesso di Cl⁻ rispetto al Na⁺: effetto acidificante, SID ridotto).' : cc < 98 ? 'ipocloremia REALE (difetto di Cl⁻ rispetto al Na⁺: effetto alcalinizzante).' : (st !== 'normale' ? 'variazione proporzionale al Na⁺ (da concentrazione/diluizione dell\'acqua libera), non un disturbo primario del Cl⁻.' : 'nel range.'));
        txt += ` Na⁺ − Cl⁻ = ${r(I.na - cl, 1)} (effetto Na–Cl sul BE secondo Story = ${r(I.na - cl - 38, 1)} mmol/L).`;
      }
      L('cl', 'Cl⁻', cl, 'mmol/L', '98–106', st, st === 'normale' ? '' : (cl > 115 || cl < 90 ? 'marcata' : 'lieve'), txt);
    }
    if (has(I.ica)) { const c = I.ica; L('ica', 'Ca²⁺ ionizzato', c, 'mmol/L', '1,15–1,30', c < 1.15 ? 'Ipocalcemia' : c > 1.30 ? 'Ipercalcemia' : 'normale', c < 0.9 ? 'grave' : c > 1.6 ? 'grave' : '', c < 1.15 ? 'Frequente dopo CEC, trasfusioni (citrato), alcalemia; target post-cardiochirurgia in genere ≥ 1,1.' : ''); }
    if (has(I.mg)) { const m = I.mg; L('mg', 'Mg²⁺', m, 'mmol/L', '0,70–1,00 (totale)', m < 0.7 ? 'Ipomagnesiemia' : m > 1.0 ? 'Ipermagnesiemia' : 'normale', m < 0.5 ? 'grave' : '', m < 0.7 ? 'Aritmogena (FA/TdP post-cardiochirurgia); mantiene l\'ipokaliemia.' : ''); }
    if (has(I.phos)) { const ph = I.phos; L('phos', 'Fosfato', ph, 'mmol/L', '0,80–1,45', ph < 0.8 ? 'Ipofosfatemia' : ph > 1.45 ? 'Iperfosfatemia' : 'normale', ph < 0.32 ? 'grave' : '', ph < 0.8 ? 'Debolezza respiratoria, difficoltà di svezzamento; refeeding.' : ph > 1.45 ? 'IRA/IRC, lisi cellulare: contribuisce all\'AG/SIG.' : ''); }
    if (has(I.glu)) { const g = I.glu; L('glu', 'Glucosio', g, 'mg/dL', '70–180 (ICU)', g < 70 ? 'Ipoglicemia' : g > 180 ? 'Iperglicemia' : 'normale', g < 54 ? 'grave' : g > 250 ? 'marcata' : '', g > 180 ? 'Target ICU 140–180 mg/dL (ADA). Se > 250 o paziente in SGLT2-i con HAGMA: dosare β-OHB.' : g < 70 ? 'Trattare subito (destrosio).' : ''); }
    if (ly.length) { out.lytes = ly; out.lyteSummary = ly.filter(l => l.status !== 'normale').map(l => l.status + (l.sev ? ' ' + l.sev : '') + ` (${l.label} ${String(l.value).replace('.', ',')})`); }
    if (has(I.na) && I.na > 145 && has(I.weight)) {
      const frac = F.tbwFrac(I.sex, I.age);
      const fwd = F.freeWaterDeficit(I.weight, frac, I.na);
      out.fwd = { value: r(fwd, 1), frac, sexKnown: I.sex === 'M' || I.sex === 'F',
        note: 'Deficit stimato (non include le perdite in corso). Ipernatriemia cronica o di durata non nota: riduzione del Na⁺ ≤ 0,5 mmol/L/h (≈ 10–12 mmol/L/24 h) con controlli ogni 4–6 h; forme acute (< 48 h) possono essere corrette più rapidamente. Le evidenze osservazionali recenti sulla velocità di correzione sono discordanti (Chacon-Palma, Kidney360 2025; Lee, Cureus 2025). Se ipovolemia/shock: prima ripristinare la volemia con cristalloidi.' };
    }

    // --- Stewart / Fencl-Figge e partizione del BE (Story) ---
    if (has(I.alb) && has(I.na) && has(I.cl)) {
      const albGl = I.alb * 10;
      const st = {};
      st.naCl = r(I.na - I.cl, 1);
      st.beNaCl = r(I.na - I.cl - 38, 1);
      st.beAlb = r(0.25 * (42 - albGl), 1);
      st.beUA = r(sbe - (I.na - I.cl - 38) - 0.25 * (42 - albGl), 1);
      st.albCharge = r(F.albCharge(albGl, pH), 1);
      if (has(I.k) && has(I.ica) && has(I.mg)) {
        const sida = I.na + I.k + 2 * I.ica + 2 * I.mg - I.cl - (has(I.lac) ? I.lac : 0);
        const phos = has(I.phos) ? I.phos : null;
        const side = hco3 + F.albCharge(albGl, pH) + (has(phos) ? F.phosCharge(phos, pH) : 0);
        st.sida = r(sida, 1); st.side = r(side, 1); st.sig = r(sida - side, 1);
        st.phosAssumed = !has(phos);
        st.sigInterp = (sida - side) > 2 ? 'SIG > 2 mEq/L: anioni non misurati (chetoni, solfati, salicilati, metaboliti di alcoli tossici, anioni dell\'IRC).' : 'SIG nella norma (0 ± 2 mEq/L).';
        if (!has(phos)) st.sigInterp += ` Fosfato non inserito: SIDe sottostimato e SIG sovrastimato di circa ${r(F.phosCharge(1.0, pH), 1)} mEq/L (per fosfato 1,0 mmol/L).`;
      }
      st.interp = [];
      if (st.beNaCl < -2) st.interp.push(`Effetto Na–Cl ${st.beNaCl} mmol/L: acidosi ipercloremica / da diluizione (SID ridotto) — tipica dopo NaCl 0.9% o priming CEC.`);
      if (st.beNaCl > 2) st.interp.push(`Effetto Na–Cl +${st.beNaCl} mmol/L: alcalosi ipocloremica / da contrazione.`);
      if (st.beAlb > 2) st.interp.push(`Effetto albumina +${st.beAlb} mmol/L: alcalosi ipoalbuminemica (riduzione di Atot) che maschera acidosi.`);
      if (st.beUA < -2) st.interp.push(`Anioni non misurati (incl. lattato) ${st.beUA} mmol/L: acidosi da anioni forti non misurati.`);
      out.stewart = st;
    }

    // --- Ossigenazione ---
    let fio2 = I.fio2;
    if (has(fio2) && fio2 > 1) fio2 = fio2 / 100;
    if (has(fio2) && (fio2 < 0.21 || fio2 > 1)) { W('FiO₂ fuori range (0.21–1.0): ossigenazione non calcolata.'); fio2 = null; }
    const patm = has(I.patm) ? I.patm : 760;
    const sup = I.oxSupport || '';
    const gradeNote = sup === 'imv' ? (has(I.peep) && I.peep < 5 ? ' — attenzione: la gradazione Global ARDS richiede PEEP ≥ 5 cmH₂O' : '')
      : sup === 'nimv' ? '' : ' — gradi validi per paziente intubato con PEEP ≥ 5 cmH₂O';
    const nonIntub = (val, thr, lab) => val <= thr ? `Criterio di ossigenazione per ARDS NON intubato soddisfatto (${lab} ≤ ${thr}) se HFNO ≥ 30 L/min o NIV/CPAP con PEEP ≥ 5 cmH₂O; gradi di gravità non definiti dalla Global Definition` : `Nessun criterio ARDS (${lab} > ${thr})`;
    if (has(I.po2) && has(fio2) && venous) out.notes.push('Campione venoso: P/F, PAO₂, gradiente A-a, a/A, OI e CaO₂ non calcolati (la PvO₂ non riflette l\'ossigenazione arteriosa). S/F calcolabile da SpO₂.');
    if (has(I.po2) && has(fio2) && !venous) {
      const ox = {};
      ox.fio2 = fio2;
      ox.pf = r(I.po2 / fio2, 0);
      const PA = F.PAO2(fio2, patm, pco2);
      ox.PAO2 = r(PA, 1);
      ox.PAO2simple = r(F.PAO2simple(fio2, patm, pco2), 1);
      ox.aa = r(PA - I.po2, 1);
      ox.aA = r(I.po2 / PA, 2);
      if (has(I.age)) {
        ox.aaNormal = r(F.aaNormal(I.age), 1);
        ox.pao2Age = r(F.pao2Age(I.age), 0);
      }
      const pf = I.po2 / fio2;
      ox.pfClass = sup === 'nimv' ? nonIntub(pf, 300, 'P/F') : (pf > 300 ? 'Nessun criterio ARDS (P/F > 300)' : (pf > 200 ? 'Lieve (200 < P/F ≤ 300)' : pf > 100 ? 'Moderata (100 < P/F ≤ 200)' : 'Grave (P/F ≤ 100)') + gradeNote);
      ox.aaInterp = (fio2 <= 0.22 && has(ox.aaNormal))
        ? (ox.aa > ox.aaNormal ? `Gradiente A-a aumentato (normale per età ≤ ${ox.aaNormal} mmHg): ipossiemia da V/Q mismatch, shunt o difetto di diffusione.` : 'Gradiente A-a normale: eventuale ipossiemia da ipoventilazione (↑PaCO₂) o bassa PiO₂.')
        : 'Con FiO₂ > 0.21 il gradiente A-a aumenta fisiologicamente (fino a ~60–70 mmHg con FiO₂ 1.0): interpretare il trend; preferire P/F e a/A (normale > 0.75).';
      if (I.po2 < 60) W(`Ipossiemia (PaO₂ ${I.po2} mmHg < 60): insufficienza respiratoria ${pco2 > 45 ? 'di tipo 2 (ipossiemico-ipercapnica)' : 'di tipo 1 (ipossiemica)'}.`);
      if (has(I.map)) ox.oi = r(F.oi(I.map, fio2, I.po2), 1);
      if (has(I.hb) && has(I.sao2)) ox.cao2 = r(F.cao2(I.hb, I.sao2, I.po2), 1);
      if (has(I.peep)) ox.peep = I.peep;
      out.oxy = ox;
    }
    if (has(I.spo2) && has(fio2)) {
      out.oxy = out.oxy || {};
      if (I.spo2 <= 97) {
        const sf = I.spo2 / fio2;
        out.oxy.sf = r(sf, 0);
        out.oxy.sfClass = sup === 'nimv' ? nonIntub(sf, 315, 'S/F') : (sf > 315 ? 'Nessun criterio ARDS (S/F > 315)' : (sf > 235 ? 'Lieve (235 < S/F ≤ 315)' : sf > 148 ? 'Moderata (148 < S/F ≤ 235)' : 'Grave (S/F ≤ 148)') + gradeNote);
      } else out.oxy.sfNote = 'S/F non valido con SpO₂ > 97% (curva di dissociazione piatta) — Global Definition ARDS (Matthay 2024).';
    }

    // --- Perfusione: gap veno-arterioso di CO₂ (campione arterioso + venoso centrale) ---
    if (!venous && (has(I.pcvco2) || has(I.scvo2))) {
      const pf2 = {};
      if (has(I.pcvco2)) {
        pf2.gap = r(I.pcvco2 - pco2, 1);
        pf2.gapInterp = pf2.gap > 6 ? 'ΔPCO₂ (cv-a) > 6 mmHg: flusso ematico/portata probabilmente inadeguati rispetto alla produzione di CO₂, anche con ScvO₂ normale → rivalutare emodinamica (eco, portata).' : pf2.gap < 0 ? 'ΔPCO₂ negativo: verificare tempi e siti di prelievo (campioni simultanei).' : 'ΔPCO₂ (cv-a) nella norma (2–6 mmHg).';
      }
      if (has(I.scvo2)) {
        pf2.scvo2 = I.scvo2;
        pf2.scvInterp = I.scvo2 < 70 ? 'ScvO₂ < 70%: apporto di O₂ potenzialmente inadeguato (bassa portata, anemia, ipossiemia) o ↑ consumo.' : 'ScvO₂ ≥ 70%: non esclude ipoperfusione (shunt microcircolatorio, ↓ estrazione) — integrare con ΔPCO₂, lattati e CRT.';
      }
      out.perf = pf2;
    }

    // --- Ventilazione ---
    const vent = {};
    if (venous && (has(I.etco2) || has(I.ve))) out.notes.push('Campione venoso: gradiente PaCO₂–EtCO₂, frazione di spazio morto, ventilatory ratio e VE per PaCO₂ target non calcolati (richiedono la PaCO₂ arteriosa; la PvCO₂ li sovrastimerebbe).');
    if (has(I.etco2) && !venous) {
      vent.gradient = r(pco2 - I.etco2, 1);
      vent.avdsf = r((pco2 - I.etco2) / pco2, 2);   // frazione di spazio morto alveolare (non VD/VT totale)
      vent.interp = (pco2 - I.etco2) > 5 ? 'Gradiente PaCO₂–EtCO₂ aumentato (> 5 mmHg): ↑ spazio morto alveolare (bassa portata, embolia polmonare, iperdistensione/PEEP eccessiva, ARDS, ipovolemia).' : 'Gradiente PaCO₂–EtCO₂ nella norma (2–5 mmHg).';
    }
    if (has(I.ve) && has(I.pco2Target) && I.pco2Target > 0 && !venous) {
      vent.veTarget = r(F.veTarget(I.ve, pco2, I.pco2Target), 1);
      vent.veNote = 'Assume VCO₂ e spazio morto costanti; con VD/VT elevato servono aumenti maggiori: modificare preferibilmente la FR (mantenendo VT 6 mL/kg PBW) e ricontrollare EGA dopo 20–30 min.';
    }
    if (has(I.height) && (I.sex === 'M' || I.sex === 'F')) {
      vent.pbw = r(F.pbw(I.sex, I.height), 1);
      vent.vt6 = r(vent.pbw * 6, 0); vent.vt8 = r(vent.pbw * 8, 0);
      if (has(I.ve) && !venous) {
        vent.vr = r(F.ventRatio(I.ve, pco2, F.pbw(I.sex, I.height)), 2);
        vent.vrInterp = vent.vr > 2 ? 'Ventilatory ratio > 2: elevato spazio morto, associato a mortalità aumentata nell\'ARDS.' : vent.vr > 1.3 ? 'Ventilatory ratio moderatamente aumentato.' : 'Ventilatory ratio vicino a 1 (normale).';
      }
    }
    if (Object.keys(vent).length) out.vent = vent;

    // --- Terapia: deficit di bicarbonato (solo informativo) ---
    const hco3TargetV = has(I.hco3Target) ? I.hco3Target : 22;
    if (has(I.weight) && I.weight > 0 && hco3 < hco3TargetV) {
      const target = hco3TargetV;
      const def = Math.max(0, F.hco3Deficit(I.weight, target, hco3));
      const defBE = F.beDeficit(I.weight, Math.min(0, sbe));
      out.therapy = {
        target, deficit: r(def, 0), deficitBE: r(defBE, 0),
        ml84: r(def, 0), ml14: r(def / 0.1667, 0), half: r(def / 2, 0),
        note: 'NaHCO₃ 8.4% = 1 mEq/mL; 4.2% = 0.5 mEq/mL; 1.4% = 0.167 mEq/mL. Somministrare metà del deficit e rivalutare con EGA. Evidenze: acidemia metabolica grave (pH ≤ 7.20) con AKI KDIGO 2–3 → BICARICU-2 (JAMA 2025): nessuna riduzione della mortalità a 90 giorni, meno KRT (35% vs 50%), bilancio idrico più positivo; SSC 2026: suggerito nello shock settico con pH ≤ 7.20 e AKI stadio 2–3 (certezza molto bassa), sconsigliato per migliorare l\'emodinamica nell\'acidemia lattica da ipoperfusione; SODa-BIC (NEJM 2026, shock con vasopressori, pH < 7.30): nessuna riduzione di MAKE30 né di mortalità → non usare di routine nell\'acidosi metabolica moderata dello shock. Metanalisi IPD BICAR-ICU + BICARICU-2 (Crit Care 2026; 1016 pazienti, pH ≤ 7.20): mortalità a 90 gg invariata (RR 0,96), meno KRT (35% vs 51%, NNT ≈ 6), possibile beneficio sulla mortalità solo con pH ≤ 7.10 (RR 0,80, analisi di sottogruppo esplorativa: ipotesi, non indicazione), Na⁺ > 150 più frequente (10% vs 4%). DKA: solo se pH < 7.0 (consenso ADA/EASD 2024). Indicazioni consolidate: NAGMA con perdita di HCO₃⁻, iperkaliemia, intossicazioni (TCA, salicilati). Richiede capacità di eliminare la CO₂ prodotta (↑VE): rischio di acidosi intracellulare paradossa, ipernatriemia, sovraccarico, ↓Ca²⁺ ionizzato, ipokaliemia.'
      };
    }

    // --- Sintesi disturbi ---
    const add = (code, label, detail) => { if (!out.disorders.find(d => d.code === code)) out.disorders.push({ code, label, detail: detail || '' }); };
    // Tipo di acidosi metabolica: 'HAGMA' | 'NAGMA' | 'MIXED' | 'UNK'
    let maType = 'UNK';
    if (agInfo) {
      if (agInfo.status === 'elevato') maType = (delta && delta.ratio != null && delta.ratio < 0.8) ? 'MIXED' : 'HAGMA';
      else maType = 'NAGMA';
    }
    out.maType = maType;
    const maLabel = () => ({
      UNK: LABEL.MA + ' (gap anionico non calcolabile: inserire Na⁺ e Cl⁻)',
      HAGMA: LABEL.MA + ' a gap anionico elevato (HAGMA)',
      NAGMA: LABEL.MA + ' a gap anionico normale, ipercloremica (NAGMA)',
      MIXED: LABEL.MA + ' mista: gap anionico elevato + gap normale (HAGMA + NAGMA)'
    })[maType];
    const respLabel = (c) => LABEL[c] + (respAcuity && primary.length === 1 && primary[0] === c ? ' ' + respAcuity : '');

    const order = primary.concat(extra);
    for (const c of order) {
      const isPrim = primary.includes(c);
      let lbl = c === 'MA' ? maLabel() : isResp(c) ? respLabel(c) : LABEL[c];
      if (c === 'MAlk' && out.chron && out.chron.baseline && /post-ipercapnica/.test(out.chron.baseline.verdict)) lbl += ' post-ipercapnica';
      add(c, lbl, isPrim ? (primary.length > 1 ? 'primario (misto)' : 'primario') : 'concomitante (da analisi del compenso)');
    }
    if (agInfo) {
      const hasMAnow = out.disorders.some(d => d.code === 'MA');
      const mk = hco3 >= REF.HCO3[0] ? ' mascherata' : '';
      if (!hasMAnow && agInfo.use >= 20) add('MA', LABEL.MA + ' a gap anionico elevato (HAGMA)' + mk, 'rilevata dal gap anionico: AG ≥ 20 indica acidosi metabolica indipendentemente da pH e HCO₃⁻');
      else if (!hasMAnow && agInfo.status === 'elevato') add('MA', LABEL.MA + ' a gap anionico elevato (HAGMA) probabile' + mk, `rilevata dal gap anionico (AG ${agInfo.use} > ${agHi}): verificare lattati/chetoni`);
      if (delta && delta.ratio != null && agInfo.status === 'elevato' && delta.ratio > 2) add('MAlk', LABEL.MAlk, 'concomitante (Δ/Δ > 2)');
      if (delta && delta.ratio == null && agInfo.status === 'elevato' && delta.corrHigh) add('MAlk', LABEL.MAlk, `concomitante (HCO₃⁻ corretto > ${r(delta.base + 2, 1)})`);
    }

    // Eziologie / gestione
    for (const d of out.disorders) {
      if (d.code === 'MA') {
        if (maType === 'HAGMA' || maType === 'MIXED' || maType === 'UNK') out.etiologyKeys.push('HAGMA');
        if (maType === 'NAGMA' || maType === 'MIXED' || maType === 'UNK') out.etiologyKeys.push('NAGMA');
      }
      if (d.code === 'MAlk') out.etiologyKeys.push(has(I.uCl) ? (I.uCl < 20 ? 'MAlk_CR' : 'MAlk_CRes') : 'MAlk');
      if (d.code === 'RA') out.etiologyKeys.push(respAcuity === 'cronica' ? 'RA_chronic' : 'RA_acute');
      if (d.code === 'RAlk') out.etiologyKeys.push('RAlk');
    }
    if (has(I.lac) && I.lac > 2) out.etiologyKeys.push('LACT');
    out.etiologyKeys = [...new Set(out.etiologyKeys)];

    // Diagnosi integrata
    if (out.disorders.length === 0) {
      out.diagnosis = 'Equilibrio acido-base nella norma.';
      if (agInfo && !/normale|ai limiti/.test(agInfo.status)) out.diagnosis += ' (Verificare gap anionico.)';
    } else {
      const parts = out.disorders.map((d, i) => d.label + (i === 0 && primary.length === 1 && compStatus && !/disturbo misto/.test(compStatus) ? ` — ${compStatus}` : ''));
      out.diagnosis = parts.join(' + ');
      if (out.disorders.length >= 3) out.diagnosis = 'TRIPLO DISTURBO: ' + out.diagnosis;
      else if (out.disorders.length === 2) out.diagnosis = 'DISTURBO MISTO: ' + out.diagnosis;
    }
    out.primaryNote = primaryNote;

    // Steps descrittivi
    out.steps.push({ n: 2, t: 'Disturbo primario', txt: primary.length ? primary.map(c => LABEL[c]).join(' + ') + (primaryNote ? ' — ' + primaryNote : '') : 'Nessuna alterazione primaria di PaCO₂/HCO₃⁻.' });
    out.steps.push({ n: 3, t: 'Compenso', txt: (compStatus ? 'Stato: ' + compStatus + '. ' : '') + out.compChecks.map(c => c.text).join(' ') });
    if (agInfo) out.steps.push({ n: 4, t: 'Gap anionico / Δ-Δ', txt: `AG ${agInfo.ag}${has(agInfo.agc) ? ' (corretto ' + agInfo.agc + ')' : ''} → ${agInfo.status}. ${delta && delta.ratio != null ? 'Δ/Δ ' + delta.ratio + ': ' + delta.interp : (delta && (delta.interp || delta.naNote)) || ''}` });

    // --- Verifica multi-metodo del disturbo misto (v1.4.0) ---
    // Boston (formule di compenso) · Copenhagen (SBE, Schlichtig 1998) · gap anionico/Δ-Δ · Stewart semplificato (Story 2004)
    {
      const NM = { RA: 'Acidosi respiratoria', RAlk: 'Alcalosi respiratoria', MA: 'Acidosi metabolica', MAlk: 'Alcalosi metabolica' };
      const support = {}; const methods = [];
      const sup = (code, m) => { (support[code] = support[code] || new Set()).add(m); };
      // 1. Boston
      const bos = primary.concat(extra.filter(x => !primary.includes(x)));
      bos.forEach(c => sup(c, 'Boston'));
      methods.push({ m: 'Boston (formule di compenso)', found: bos.map(c => NM[c]), txt: out.compChecks.map(c => c.rule + ' → ' + (c.verdict || '')).join(' · ') || (primary.length ? '' : 'nessun disturbo primario') });
      // 2. Copenhagen (SBE)
      const cop = []; const tolP = 5, tolB = 2; let copTxt = '';
      const metFromSBE = () => { if (sbe < -tolB) cop.push('MA'); else if (sbe > tolB) cop.push('MAlk'); };
      if (primary.length === 0) { metFromSBE(); if (pco2 > 45) cop.push('RA'); if (pco2 < 35) cop.push('RAlk'); copTxt = `SBE ${r(sbe, 1)} (normale ±2)`; }
      else if (primary.length === 2) { primary.forEach(c => cop.push(c)); copTxt = 'due componenti primarie concordi'; }
      else {
        const p = primary[0];
        if (p === 'MA' || p === 'MAlk') {
          cop.push(p);
          const e = p === 'MA' ? 40 + sbe : 40 + 0.6 * sbe;
          copTxt = `PaCO₂ attesa = 40 + ${p === 'MA' ? 'SBE' : '0,6·SBE'} = ${r(e, 1)} ± ${tolP} mmHg (misurata ${r(pco2, 1)})`;
          if (pco2 > e + tolP) cop.push('RA'); else if (pco2 < e - tolP) cop.push('RAlk');
        } else {
          cop.push(p);
          const ca = 0, cc = 0.4 * (pco2 - 40), lo = Math.min(ca, cc) - tolB, hi = Math.max(ca, cc) + tolB;
          copTxt = `SBE atteso: acuta ≈ 0, cronica ≈ 0,4·ΔPaCO₂ = ${r(cc, 1)} → range ${r(lo, 1)}…${r(hi, 1)} (misurato ${r(sbe, 1)})`;
          if (sbe < lo) cop.push('MA'); else if (sbe > hi) cop.push('MAlk');
        }
      }
      cop.forEach(c => sup(c, 'Copenhagen'));
      methods.push({ m: 'Copenhagen (SBE)', found: cop.map(c => NM[c]), txt: copTxt });
      // 3. Gap anionico / Δ-Δ
      if (agInfo) {
        const ag = []; let t = `AG ${agInfo.use} (${agInfo.status})`;
        if (agInfo.status === 'elevato') { ag.push('MA'); t += ' → HAGMA'; }
        if (delta && delta.ratio != null && delta.ratio < 0.8 && maPresent) t += ' · Δ/Δ ' + delta.ratio + ' → NAGMA associata';
        if (delta && ((delta.ratio != null && delta.ratio > 2 && agInfo.status === 'elevato') || (delta.ratio == null && agInfo.status === 'elevato' && delta.corrHigh))) { ag.push('MAlk'); t += ' · Δ/Δ o HCO₃⁻ corretto → alcalosi metabolica associata'; }
        ag.forEach(c => sup(c, 'Gap anionico'));
        methods.push({ m: 'Gap anionico / Δ-Δ', found: ag.map(c => NM[c]), txt: t });
      } else methods.push({ m: 'Gap anionico / Δ-Δ', found: null, txt: 'non calcolabile (inserire Na⁺ e Cl⁻)' });
      // 4. Stewart semplificato (Story): effetto Na–Cl sempre; albumina se inserita
      let hidden = null;
      if (has(I.na) && has(I.cl)) {
        const eNaCl = I.na - I.cl - 38, eAlb = has(I.alb) ? 0.25 * (42 - I.alb * 10) : null;
        const eUA = has(eAlb) ? sbe - eNaCl - eAlb : null;
        const acid = [], alk = [];
        if (eNaCl < -2) acid.push(`ipercloremica/da diluizione (Na–Cl ${r(eNaCl, 1)})`); if (eNaCl > 2) alk.push(`ipocloremica/da contrazione (Na–Cl +${r(eNaCl, 1)})`);
        if (has(eAlb) && eAlb > 2) alk.push(`ipoalbuminemica (+${r(eAlb, 1)})`);
        if (has(eUA) && eUA < -2) acid.push(`anioni non misurati/lattato (${r(eUA, 1)})`); if (has(eUA) && eUA > 2) alk.push(`altri cationi/anioni (residuo +${r(eUA, 1)})`);
        let t = `Na–Cl ${r(eNaCl, 1)}` + (has(eAlb) ? ` · albumina ${eAlb > 0 ? '+' : ''}${r(eAlb, 1)} · anioni non misurati ${r(eUA, 1)}` : ' · albumina non inserita');
        if (!has(eAlb)) {
          const resid = sbe - eNaCl;
          if (eNaCl < -2 && resid > 2) { alk.push(`componente alcalinizzante non identificata (+${r(resid, 1)}; probabile ipoalbuminemia)`); t += ` · residuo SBE − effetto Na–Cl = +${r(resid, 1)}`; }
          if (eNaCl > 2 && resid < -2) { acid.push(`componente acidificante non identificata (${r(resid, 1)}; lattato/anioni non misurati?)`); t += ` · residuo ${r(resid, 1)}`; }
        }
        if (acid.length) sup('MA', 'Stewart'); if (alk.length) sup('MAlk', 'Stewart');
        if (acid.length && alk.length) hidden = { acid, alk };
        methods.push({ m: 'Stewart semplificato (Story)', found: [].concat(acid.map(x => 'Acidificante: ' + x), alk.map(x => 'Alcalinizzante: ' + x)), txt: t });
      } else methods.push({ m: 'Stewart semplificato (Story)', found: null, txt: 'non calcolabile (inserire Na⁺ e Cl⁻; albumina per la partizione completa)' });
      // Consenso
      const comps = Object.keys(support).map(c => ({ code: c, label: NM[c], n: support[c].size, by: [...support[c]] })).sort((a, b) => b.n - a.n);
      const avail = methods.filter(m => m.found !== null).length;
      const strong = comps.filter(c => c.n >= 2), weak = comps.filter(c => c.n === 1);
      let verdict, level;
      if (strong.length >= 2) { verdict = 'Disturbo misto CONFERMATO: ' + strong.map(c => c.label).join(' + ') + ` (ognuna supportata da ≥ 2 metodi su ${avail})`; level = 'confermato'; }
      else if (hidden && !['Boston', 'Copenhagen', 'Gap anionico'].some(m => (support.MA && support.MA.has(m)) || (support.MAlk && support.MAlk.has(m)))) { verdict = `Disturbo metabolico misto NASCOSTO (Stewart): componenti acidificanti (${hidden.acid.join('; ')}) bilanciate da componenti alcalinizzanti (${hidden.alk.join('; ')}): si annullano a vicenda (SBE ${r(sbe, 1)}) e restano invisibili alle formule tradizionali.`; level = 'nascosto'; }
      else if (comps.length >= 2) { verdict = 'Disturbo misto POSSIBILE: ' + comps.map(c => `${c.label} [${c.by.join(', ')}]`).join(' + ') + ' — la componente aggiuntiva è sostenuta da un solo metodo: confermare con dati mancanti/EGA seriati.'; level = 'possibile'; }
      else if (comps.length === 1) { verdict = `Disturbo semplice (${comps[0].label}): nessun metodo indica un secondo disturbo.`; level = 'semplice'; }
      else { verdict = 'Nessun disturbo acido-base identificato dai metodi disponibili.'; level = 'nessuno'; }
      if (hidden && level !== 'nascosto') verdict += ` Stewart: componenti metaboliche opposte (${hidden.acid.join('; ')} / ${hidden.alk.join('; ')}).`;
      const missing = []; if (!has(I.na) || !has(I.cl)) missing.push('Na⁺/Cl⁻'); if (!has(I.alb)) missing.push('albumina'); if (!has(I.lac)) missing.push('lattati'); if (!has(I.prevPco2)) missing.push('EGA precedente');
      out.mixed = { methods, comps, verdict, level, available: avail, reliability: avail >= 4 && has(I.alb) ? 'alta' : avail >= 3 ? 'moderata' : 'bassa', missing };
    }

    // Azioni sintetiche prioritarie
    if (pH < 7.20) out.actions.push('Acidemia grave: ricerca e trattamento immediato della causa; valutare supporto ventilatorio/emodinamico; considerare NaHCO₃ se pH ≤ 7.20 con AKI KDIGO 2–3 (riduce il ricorso alla KRT, non la mortalità — BICARICU-2; SSC 2026) o perdita di bicarbonato (metanalisi IPD 2026: possibile beneficio sulla mortalità solo con pH ≤ 7.10, dato esplorativo); non di routine nell\'acidosi moderata dello shock (SODa-BIC 2026). Monitorare Na⁺, K⁺ e Ca²⁺ ionizzato.');
    if (pH > 7.55) out.actions.push('Alcalemia grave: rischio di aritmie, convulsioni, ↓Ca²⁺ ionizzato, ↓K⁺; correggere causa ed elettroliti, ridurre ventilazione minuto se iatrogena.');
    if (pco2 > 60 && pH < 7.25) out.actions.push('Ipercapnia con acidemia: valutare NIV/ventilazione invasiva o ottimizzazione dei parametri (↑FR/VT entro i limiti protettivi).');
    if (has(I.k) && I.k < 3.0) out.actions.push('Ipokaliemia significativa: correggere prima/durante la correzione dell\'acidosi (l\'alcalinizzazione abbassa ulteriormente il K⁺).');
    if (has(I.na) && (I.na >= 150 || I.na < 125)) out.actions.push(I.na >= 150 ? `Ipernatriemia ${I.na >= 160 ? 'grave' : 'moderata'} (Na⁺ ${I.na}): stimare il deficit di acqua libera, ridurre gli apporti di sodio (NaHCO₃, NaCl), correggere con acqua libera/soluzioni ipotoniche a velocità controllata (≤ 0,5 mmol/L/h se cronica) e ricontrollare il Na⁺ ogni 4–6 h.` : `Iponatriemia grave (Na⁺ ${I.na}): valutare sintomi neurologici (NaCl 3% se gravi); correzione ≤ 8–10 mmol/L/24 h.`);
    if (has(I.k) && I.k > 6.0) out.actions.push('Iperkaliemia: protocollo di trattamento urgente (calcio, insulina-glucosio, β2-agonisti, NaHCO₃ se acidosi, dialisi).');

    out.ok = true;
    return out;
  }

  // ------------------------------------------------------------------
  // Casi di validazione (valori coerenti con Henderson-Hasselbalch)
  // ------------------------------------------------------------------
  const CASES = [
    { id: 'C01', name: 'Normale', input: { pH: 7.39, pco2: 40, hco3: 24, na: 140, cl: 104, alb: 4.0 },
      expect: { primary: [], disorders: [], agStatus: 'normale' } },
    { id: 'C02', name: 'Chetoacidosi diabetica (HAGMA pura, compenso appropriato)', input: { pH: 7.27, pco2: 22, hco3: 10, na: 135, cl: 100, k: 5.5, alb: 4.0, glu: 520, urea: 60 },
      expect: { primary: ['MA'], compVerdict: 'appropriato', comp: 'parzialmente compensato', agStatus: 'elevato', ag: 25, ratioRange: [0.8, 2.0], disorders: ['MA'] } },
    { id: 'C03', name: 'Acidosi respiratoria acuta (sedazione/oppioidi)', input: { pH: 7.25, pco2: 60, hco3: 26 },
      expect: { primary: ['RA'], acuity: 'acuta', compVerdict: 'appropriato', disorders: ['RA'] } },
    { id: 'C04', name: 'Acidosi respiratoria cronica (BPCO)', input: { pH: 7.33, pco2: 60, hco3: 31 },
      expect: { primary: ['RA'], acuity: 'cronica', compVerdict: 'appropriato', comp: 'parzialmente compensato', disorders: ['RA'] } },
    { id: 'C05', name: 'Alcalosi metabolica da vomito/SNG', input: { pH: 7.51, pco2: 46, hco3: 36, na: 138, cl: 88, uCl: 8 },
      expect: { primary: ['MAlk'], compVerdict: 'appropriato', disorders: ['MAlk'], etiology: 'MAlk_CR' } },
    { id: 'C06', name: 'Arresto cardiaco: acidosi mista', input: { pH: 7.09, pco2: 50, hco3: 15, na: 140, cl: 100, lac: 9 },
      expect: { primary: ['RA', 'MA'], disorders: ['RA', 'MA'] } },
    { id: 'C07', name: 'Salicilati: alcalosi respiratoria + acidosi metabolica', input: { pH: 7.46, pco2: 20, hco3: 14, na: 140, cl: 103, chronicity: 'acute' },
      expect: { primary: ['RAlk'], acuity: 'acuta', compVerdict: 'fuori range (basso)', extra: 'MA', disorders: ['RAlk', 'MA'] } },
    { id: 'C08', name: 'HAGMA + alcalosi metabolica (Δ/Δ > 2)', input: { pH: 7.32, pco2: 35, hco3: 18, na: 140, cl: 92, alb: 4.0 },
      expect: { primary: ['MA'], compVerdict: 'appropriato', comp: 'parzialmente compensato', agStatus: 'elevato', ratioRange: [2.01, 10], disorders: ['MA', 'MAlk'] } },
    { id: 'C09', name: 'Diarrea: NAGMA ipercloremica', input: { pH: 7.30, pco2: 29, hco3: 14, na: 138, cl: 115, alb: 4.0, uNa: 30, uK: 20, uCl: 80 },
      expect: { primary: ['MA'], compVerdict: 'appropriato', agStatus: 'normale', disorders: ['MA'], etiology: 'NAGMA', uagNeg: true } },
    { id: 'C10', name: 'HAGMA mascherata da ipoalbuminemia', input: { pH: 7.31, pco2: 40, hco3: 20, na: 140, cl: 108, alb: 2.0 },
      expect: { agStatus: 'elevato', agc: 17, masked: true } },
    { id: 'C11', name: 'Alcalosi respiratoria cronica completamente compensata', input: { pH: 7.44, pco2: 30, hco3: 20 },
      expect: { primary: ['RAlk'], acuity: 'cronica', comp: 'completamente compensato', disorders: ['RAlk'] } },
    { id: 'C12', name: 'Gradiente A-a in aria ambiente (60 anni)', input: { pH: 7.40, pco2: 40, hco3: 24.4, po2: 90, fio2: 0.21, age: 60, patm: 760 },
      expect: { PAO2: 101.8, aa: 11.8, pf: 429 } },
    { id: 'C13', name: 'Acidosi resp. con alcalosi metabolica (diuretici + ipercapnia)', input: { pH: 7.40, pco2: 60, hco3: 36.6 },
      expect: { primaryAny: ['RA', 'MAlk'] } },
    { id: 'C14', name: 'Incoerenza interna (HCO₃⁻ errato)', input: { pH: 7.40, pco2: 40, hco3: 30 },
      expect: { consistency: 'incoerente' } },
    { id: 'C15', name: 'Post-CEC: acidosi ipercloremica + lattica', input: { pH: 7.32, pco2: 33, hco3: 17, na: 141, cl: 114, alb: 2.8, lac: 3.5, k: 4.2, ica: 1.1, mg: 0.9, phos: 1.2 },
      expect: { primary: ['MA'], compVerdict: 'appropriato', agStatus: 'ai limiti superiori', ratioRange: [0, 0.4], disorders: ['MA'], etiology: 'NAGMA', stewartNaClNeg: true } },
    { id: 'C16', name: 'Post-CEC con ipoventilazione (Winter superato)', input: { pH: 7.29, pco2: 36, hco3: 17, na: 141, cl: 114, alb: 2.8 },
      expect: { primary: ['MA'], compVerdict: 'insufficiente', disorders: ['MA', 'RA'] } },
    // --- Regressione audit v1.1.0 ---
    { id: 'C17', name: 'Alcalosi resp. cronica con elettroliti: Δ/Δ non applicabile', input: { pH: 7.44, pco2: 30, hco3: 20, na: 140, cl: 108, alb: 4.0 },
      expect: { primary: ['RAlk'], disorders: ['RAlk'], agStatus: 'normale', deltaNA: true } },
    { id: 'C18', name: '"Includi K⁺" senza K⁺: AG confrontato con 12', input: { pH: 7.27, pco2: 22, hco3: 10, na: 135, cl: 100, alb: 4.0, useK: true },
      expect: { ag: 25, agNormal: 12, agStatus: 'elevato', disorders: ['MA'] } },
    { id: 'C19', name: 'AG elevato con Δ/Δ < 0.4: HAGMA + NAGMA', input: { pH: 7.20, pco2: 22, hco3: 8.5, na: 140, cl: 115.5, alb: 4.0 },
      expect: { primary: ['MA'], compVerdict: 'appropriato', agStatus: 'elevato', ratioRange: [0, 0.4], maType: 'MIXED', etiology: 'NAGMA', disorders: ['MA'] } },
    { id: 'C20', name: 'BPCO cronica + acidosi lattica: base HCO₃⁻ = atteso cronico', input: { pH: 7.20, pco2: 60, hco3: 23, na: 140, cl: 97, alb: 4.0, chronicity: 'chronic' },
      expect: { primary: ['RA'], comp: 'non appropriato → disturbo misto', disorders: ['RA', 'MA'], absent: 'MAlk', ratioRange: [0.8, 2.0] } },
    { id: 'C21', name: 'Acidosi metabolica lieve: compenso atteso minimo', input: { pH: 7.34, pco2: 40, hco3: 21.2 },
      expect: { primary: ['MA'], compVerdict: 'appropriato', comp: 'compenso atteso minimo (disturbo lieve)', disorders: ['MA'] } },
    // --- Regressione revisione v1.2.0 ---
    { id: 'C22', name: 'PaCO₂ inserita in kPa con unità mmHg (5,3)', input: { pH: 7.40, pco2: 5.3 },
      expect: { error: true } },
    { id: 'C23', name: 'Valori negativi/non plausibili esclusi (PaO₂ −80, albumina 35 in g/dL)', input: { pH: 7.40, pco2: 40, hco3: 24.4, po2: -80, fio2: 0.4, na: 140, cl: 104, alb: 35 },
      expect: { noOxy: true, agc: null, warnMin: 2 } },
    { id: 'C24', name: 'ARDS non intubato (HFNO): P/F 150 senza gradazione', input: { pH: 7.46, pco2: 33, hco3: 23.2, po2: 75, fio2: 0.5, oxSupport: 'nimv' },
      expect: { pfClassRe: 'NON intubato' } },
    { id: 'C25', name: 'Intubato, P/F 90 e S/F 148: grave', input: { pH: 7.30, pco2: 50, hco3: 24.2, po2: 72, fio2: 0.8, spo2: 92, oxSupport: 'imv', peep: 12 },
      expect: { pf: 90, pfClassRe: '^Grave', sfClassRe: '^Grave' } },
    { id: 'C26', name: 'Campione venoso: ossigenazione da PvO₂ non calcolata', input: { pH: 7.30, pco2: 50, hco3: 24.2, po2: 40, fio2: 0.4, sample: 'ven' },
      expect: { noOxy: true, warnRe: 'VENOSO' } },
    { id: 'C27', name: 'Post-CEC: ΔPCO₂ cv-a 9 mmHg con ScvO₂ 72%', input: { pH: 7.34, pco2: 38, hco3: 20.1, lac: 3.1, pcvco2: 47, scvo2: 72 },
      expect: { gap: 9, gapRe: '> 6' } },
    // --- Regressione revisione v1.3.0 ---
    { id: 'C28', name: 'Ipercapnia lieve con pH normale, SBE +2,1, ipernatriemia e ipercloremia (EGA reale, ventilato)', input: { pH: 7.37, pco2: 47.5, hco3: 25.7, be: 2.1, na: 154, k: 4, cl: 120.6, useK: true, lac: 0.5, po2: 77, fio2: 0.6, spo2: 95, sao2: 95, hb: 11.3, glu: 137.5, peep: 5, oxSupport: 'imv', weight: 70, sex: 'M', age: 70 },
      expect: { primary: ['RA'], comp: 'completamente compensato', disorders: ['RA'], pf: 128, pfClassRe: '^Moderata', lyte: { na: 'Ipernatriemia', cl: 'Ipercloremia' }, clCorrMin: 106, fwd: 3.5, warnRe: 'albumina' } },
    { id: 'C29', name: 'Campione venoso con EtCO₂: spazio morto non calcolato', input: { pH: 7.35, pco2: 46, hco3: 24.6, etco2: 35, sample: 'ven' },
      expect: { noVentGradient: true } },
    { id: 'C30', name: 'Acidosi respiratoria acuta con pH normale-basso: disturbo lieve', input: { pH: 7.36, pco2: 46, hco3: 25.2 },
      expect: { primary: ['RA'], compRe: 'disturbo lieve' } },
    // --- Regressione v1.4.0: diagnosi differenziale acuta/cronica e verifica multi-metodo del disturbo misto ---
    { id: 'C31', name: 'Acuta su cronica (EGA precedente: BPCO con PaCO₂ 60 / HCO₃⁻ 32, 6 h prima)', input: { pH: 7.26, pco2: 75, hco3: 33.5, prevPco2: 60, prevHco3: 32, prevHours: 6 },
      expect: { primary: ['RA'], acuity: 'acuta su cronica', chronMethod: 'EGA precedente' } },
    { id: 'C32', name: 'Alcalosi metabolica post-ipercapnica (PaCO₂ 70 → 42 in 12 h)', input: { pH: 7.52, pco2: 42, hco3: 34, prevPco2: 70, prevHco3: 35, prevHours: 12 },
      expect: { primary: ['MAlk'], baselineRe: 'post-ipercapnica', dxRe: 'post-ipercapnica' } },
    { id: 'C33', name: 'Ipercapnia lieve + BPCO in anamnesi, senza EGA precedente', input: { pH: 7.37, pco2: 47.5, hco3: 25.7, be: 2.1, na: 154, k: 4, cl: 120.6, useK: true, hxCOPD: true },
      expect: { primary: ['RA'], acuity: 'probabilmente cronica (anamnesi + indici)', scoreRel: 'bassa', mixedLevel: 'nascosto' } },
    { id: 'C34', name: 'Acidosi respiratoria con ΔPaCO₂ ampia: concordanza degli indici affidabile', input: { pH: 7.30, pco2: 70, hco3: 33.7 },
      expect: { primary: ['RA'], acuity: 'cronica', scoreRel: 'alta', mixedLevel: 'semplice' } },
    { id: 'C35', name: 'Arresto cardiaco: misto confermato da più metodi', input: { pH: 7.09, pco2: 50, hco3: 15, na: 140, cl: 100, lac: 9 },
      expect: { mixedLevel: 'confermato' } },
    // --- Regressione v1.4.1: PaCO₂ 39,6 (< 40 ma nel range) con alcalemia → non è alcalosi respiratoria ---
    { id: 'C36', name: 'Alcalosi metabolica ipocloremica con PaCO₂ 39,6 (EGA reale: non è alcalosi respiratoria)', input: { pH: 7.49, pco2: 39.6, hco3: 30.1, be: 6.8, na: 141, k: 3.7, cl: 98, ica: 1.14, glu: 128, lac: 1.0, useK: true },
      expect: { primary: ['MAlk'], compVerdict: 'appropriato', disorders: ['MAlk'], absent: 'RAlk', ag: 16.6, agStatus: 'ai limiti superiori', noteRe: 'nessuna componente respiratoria primaria', mixedLevel: 'semplice' } }
  ];

  function close(a, b, tol) { return a != null && Math.abs(a - b) <= tol; }

  function runValidation() {
    const results = [];
    for (const c of CASES) {
      const res = analyze(c.input);
      const checks = [];
      if (c.expect.error) { checks.push({ label: 'Errore di validazione segnalato', pass: !res.ok && res.errors.length > 0, got: res.errors.join(' ') }); results.push({ id: c.id, name: c.name, pass: checks.every(x => x.pass), checks, diagnosis: res.errors.join(' ') }); continue; }
      const e = c.expect;
      const codes = res.disorders.map(d => d.code);
      const push = (label, pass, got) => checks.push({ label, pass: !!pass, got });
      // coerenza H-H del caso stesso
      if (c.input.hco3 != null && c.id !== 'C14') {
        const hh = F.hco3HH(c.input.pH, c.input.pco2);
        push('Caso coerente (H-H ± 10%)', Math.abs(hh - c.input.hco3) <= Math.max(1, 0.1 * hh), r(hh, 1));
      }
      if (e.primary) push('Disturbo primario = ' + (e.primary.join('+') || 'nessuno'), JSON.stringify(res.primary) === JSON.stringify(e.primary), res.primary.join('+') || 'nessuno');
      if (e.primaryAny) push('Primario tra ' + e.primaryAny.join('/'), res.primary.some(p => e.primaryAny.includes(p)), res.primary.join('+'));
      if (e.comp) push('Compenso = ' + e.comp, res.compStatus === e.comp, res.compStatus);
      if (e.compVerdict) push('Appropriatezza = ' + e.compVerdict, res.compChecks[0] && res.compChecks[0].verdict === e.compVerdict, res.compChecks[0] && res.compChecks[0].verdict);
      if (e.acuity) push('Cronicità = ' + e.acuity, res.respAcuity === e.acuity, res.respAcuity);
      if (e.extra) push('Disturbo concomitante ' + e.extra, codes.includes(e.extra), codes.join('+'));
      if (e.disorders) push('Disturbi = ' + (e.disorders.join('+') || 'nessuno'), JSON.stringify(codes) === JSON.stringify(e.disorders), codes.join('+') || 'nessuno');
      if (e.agStatus) push('AG ' + e.agStatus, res.ag && res.ag.status === e.agStatus, res.ag && res.ag.status);
      if (e.ag != null) push('AG = ' + e.ag, res.ag && close(res.ag.ag, e.ag, 0.2), res.ag && res.ag.ag);
      if (e.agc != null) push('AG corretto = ' + e.agc, res.ag && close(res.ag.agc, e.agc, 0.2), res.ag && res.ag.agc);
      if (e.masked) push('HAGMA mascherata segnalata', res.ag && res.ag.masked, res.ag && res.ag.masked);
      if (e.ratioRange) push(`Δ/Δ in [${e.ratioRange.join('–')}]`, res.delta && res.delta.ratio >= e.ratioRange[0] && res.delta.ratio <= e.ratioRange[1], res.delta && res.delta.ratio);
      if (e.etiology) push('Eziologia ' + e.etiology, res.etiologyKeys.includes(e.etiology), res.etiologyKeys.join(','));
      if (e.uagNeg) push('UAG negativo', res.uag && res.uag.value < 0, res.uag && res.uag.value);
      if (e.PAO2 != null) push('PAO₂ = ' + e.PAO2, res.oxy && close(res.oxy.PAO2, e.PAO2, 0.3), res.oxy && res.oxy.PAO2);
      if (e.aa != null) push('Gradiente A-a = ' + e.aa, res.oxy && close(res.oxy.aa, e.aa, 0.3), res.oxy && res.oxy.aa);
      if (e.pf != null) push('P/F = ' + e.pf, res.oxy && close(res.oxy.pf, e.pf, 1), res.oxy && res.oxy.pf);
      if (e.consistency) push('Coerenza = ' + e.consistency, res.v.consistency === e.consistency, res.v.consistency);
      if (e.deltaNA) push('Δ/Δ non interpretato (nessuna acidosi metabolica)', res.delta && res.delta.ratio == null && !res.delta.interp, res.delta && (res.delta.ratio != null ? res.delta.ratio : res.delta.interp));
      if (e.agNormal != null) push('AG di riferimento = ' + e.agNormal, res.ag && res.ag.normal === e.agNormal, res.ag && res.ag.normal);
      if (e.maType) push('Tipo di acidosi metabolica = ' + e.maType, res.maType === e.maType, res.maType);
      if (e.absent) push('Assente: ' + e.absent, !codes.includes(e.absent), codes.join('+'));
      if (e.noOxy) push('Ossigenazione da PO₂ non calcolata', !(res.oxy && res.oxy.pf != null), res.oxy && res.oxy.pf);
      if ('agc' in e && e.agc === null) push('AG non corretto (albumina esclusa)', res.ag && res.ag.agc == null, res.ag && res.ag.agc);
      if (e.warnMin) push('Avvisi ≥ ' + e.warnMin, res.warnings.length >= e.warnMin, res.warnings.length);
      if (e.warnRe) push('Avviso ' + e.warnRe, res.warnings.some(w => new RegExp(e.warnRe).test(w)), res.warnings.join(' | '));
      if (e.pfClassRe) push('Classe P/F ~ ' + e.pfClassRe, res.oxy && new RegExp(e.pfClassRe).test(res.oxy.pfClass), res.oxy && res.oxy.pfClass);
      if (e.sfClassRe) push('Classe S/F ~ ' + e.sfClassRe, res.oxy && new RegExp(e.sfClassRe).test(res.oxy.sfClass), res.oxy && res.oxy.sfClass);
      if (e.gap != null) push('ΔPCO₂ cv-a = ' + e.gap, res.perf && close(res.perf.gap, e.gap, 0.2), res.perf && res.perf.gap);
      if (e.gapRe) push('Interpretazione ΔPCO₂ ' + e.gapRe, res.perf && res.perf.gapInterp.includes(e.gapRe), res.perf && res.perf.gapInterp);
      if (e.lyte) Object.entries(e.lyte).forEach(([k, v]) => push(`Elettrolita ${k}: ${v}`, res.lytes && res.lytes.some(l => l.code === k && l.status === v), res.lytes && JSON.stringify(res.lytes.filter(l => l.code === k).map(l => l.status))));
      if (e.clCorrMin != null) push('Cl⁻ corretto > ' + e.clCorrMin, res.clCorr > e.clCorrMin, res.clCorr);
      if (e.fwd != null) push('Deficit di acqua libera ≈ ' + e.fwd + ' L', res.fwd && close(res.fwd.value, e.fwd, 0.1), res.fwd && res.fwd.value);
      if (e.noVentGradient) push('Gradiente PaCO₂–EtCO₂ non calcolato su campione venoso', !(res.vent && res.vent.gradient != null), res.vent && res.vent.gradient);
      if (e.compRe) push('Compenso ~ ' + e.compRe, new RegExp(e.compRe).test(res.compStatus || ''), res.compStatus);
      if (e.chronMethod) push('Metodo cronicità = ' + e.chronMethod, res.chron && res.chron.method === e.chronMethod, res.chron && res.chron.method);
      if (e.baselineRe) push('EGA precedente ~ ' + e.baselineRe, res.chron && res.chron.baseline && new RegExp(e.baselineRe).test(res.chron.baseline.verdict), res.chron && res.chron.baseline && res.chron.baseline.verdict);
      if (e.dxRe) push('Diagnosi ~ ' + e.dxRe, new RegExp(e.dxRe).test(res.diagnosis), res.diagnosis);
      if (e.scoreRel) push('Affidabilità indici = ' + e.scoreRel, res.chron && res.chron.score && res.chron.score.reliability === e.scoreRel, res.chron && res.chron.score && res.chron.score.reliability);
      if (e.mixedLevel) push('Verifica disturbo misto = ' + e.mixedLevel, res.mixed && res.mixed.level === e.mixedLevel, res.mixed && res.mixed.level);
      if (e.noteRe) push('Nota disturbo primario ~ ' + e.noteRe, new RegExp(e.noteRe).test(res.primaryNote || ''), res.primaryNote);
      if (e.stewartNaClNeg) push('Effetto Na–Cl negativo (Stewart)', res.stewart && res.stewart.beNaCl < 0, res.stewart && res.stewart.beNaCl);
      results.push({ id: c.id, name: c.name, pass: checks.every(x => x.pass), checks, diagnosis: res.diagnosis });
    }
    return results;
  }

  return { VERSION, CONTENT_DATE, REF, F, analyze, CASES, runValidation, kPa2mmHg, round: r };
});
