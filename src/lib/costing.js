const r2 = (n) => Math.round((Number(n) || 0) * 100) / 100;

export function computeCostItem(item = {}) {
  const cat = String(item.category || 'other').toLowerCase();
  const mode = String(item.calc_mode || 'lump_sum').toLowerCase();
  const qty = Math.max(0, Number(item.qty ?? 1));
  const units = Math.max(0, Number(item.units ?? 1));
  const unitRate = Math.max(0, Number(item.unit_rate || 0));
  const driver = Math.max(0, Number(item.driver_allowance || 0));
  const toll = Math.max(0, Number(item.toll || 0));
  const parking = Math.max(0, Number(item.parking || 0));
  const extra = Math.max(0, Number(item.extra_charge || 0));
  const hasOverride = item.override_total !== null && item.override_total !== undefined && item.override_total !== '';
  const override = hasOverride ? Math.max(0, Number(item.override_total || 0)) : null;

  let calculated = 0;
  if (cat === 'hotel') {
    if (mode === 'nightly') {
      calculated = unitRate * Math.max(1, qty) * Math.max(1, units) + extra;
    } else {
      calculated = unitRate + extra;
    }
  } else if (cat === 'transport') {
    if (mode === 'per_day' || mode === 'per_km') {
      calculated = (unitRate * Math.max(1, units) + driver + toll + parking + extra) * Math.max(1, qty);
    } else {
      calculated = (unitRate + driver + toll + parking + extra) * Math.max(1, qty || 1);
    }
  } else {
    if (mode === 'per_person') {
      calculated = unitRate * Math.max(1, qty) * Math.max(1, units) + extra;
    } else {
      calculated = unitRate * Math.max(1, qty || 1) + extra;
    }
  }

  return {
    computed_total: override !== null ? r2(override) : r2(calculated),
    auto_calculated: r2(calculated),
    overridden: override !== null,
  };
}

export function computePlannerOption(opt = {}, costItems = []) {
  const adults = Math.max(1, Number(opt.adults || 2));
  const children = Math.max(0, Number(opt.children || 0));
  const infants = Math.max(0, Number(opt.infants || 0));
  const rooms = Math.max(1, Number(opt.rooms || Math.ceil(adults / 2)));
  const pricingMode = ['margin_gst', 'gross_gst', 'lump_sum'].includes(opt.pricing_mode) ? opt.pricing_mode : 'margin_gst';
  const markupType = opt.markup_type === 'fixed' ? 'fixed' : 'pct';
  const markupVal = Math.max(0, Number(opt.markup_val ?? 12));
  const gstPct = Math.max(0, Number(opt.gst_pct ?? (pricingMode === 'gross_gst' ? 5 : 18)));
  const discount = Math.max(0, Number(opt.discount || 0));
  const singleSupp = Math.max(0, Number(opt.single_supp || 0));
  const childRatePct = Math.min(100, Math.max(0, Number(opt.child_rate_pct ?? 75)));
  const infantFee = Math.max(0, Number(opt.infant_fee || 0));
  const extraRoomCharge = Math.max(0, Number(opt.extra_room_charge || 0));
  const roundRule = ['ceil100', 'ceil50', 'exact'].includes(opt.round_rule) ? opt.round_rule : 'exact';
  const manualPerAdult = Number(opt.manual_per_adult || 0) > 0 ? Math.round(Number(opt.manual_per_adult)) : null;

  const byCategory = {
    hotel: 0,
    transport: 0,
    activity: 0,
    meal: 0,
    guide: 0,
    ticket: 0,
    other: 0,
  };

  for (const item of costItems) {
    const c = computeCostItem(item);
    const cat = byCategory[item.category] !== undefined ? item.category : 'other';
    byCategory[cat] = r2(byCategory[cat] + c.computed_total);
  }

  const base_cost = r2(Object.values(byCategory).reduce((s, v) => s + v, 0));
  const rawMarkup = markupType === 'fixed' ? markupVal : (base_cost * markupVal) / 100;
  const markup_amt = Math.round(rawMarkup);
  const netAfterDiscount = Math.max(0, base_cost + markup_amt - discount);

  let tax_amt = 0;
  if (pricingMode === 'margin_gst') {
    const taxableMargin = Math.max(0, markup_amt - discount);
    tax_amt = Math.round((taxableMargin * gstPct) / 100);
  } else if (pricingMode === 'gross_gst') {
    tax_amt = Math.round((netAfterDiscount * gstPct) / 100);
  }

  const selling_total = Math.round(netAfterDiscount + tax_amt + singleSupp + extraRoomCharge);
  const infantTotal = infants * infantFee;
  const adultEq = adults + (children * childRatePct) / 100;
  const rawPerAdult = adultEq > 0 ? Math.max(0, selling_total - infantTotal) / adultEq : selling_total;

  const roundedPerAdult = roundRule === 'ceil100'
    ? Math.ceil(rawPerAdult / 100) * 100
    : roundRule === 'ceil50'
      ? Math.ceil(rawPerAdult / 50) * 50
      : Math.round(rawPerAdult);

  const per_adult = manualPerAdult || roundedPerAdult;
  const per_child = children > 0 ? Math.round((per_adult * childRatePct) / 100) : 0;

  const warnings = [];
  if (base_cost <= 0) warnings.push('Base cost is ₹0 — add hotel, transport, or land package cost items.');
  if (discount > markup_amt && markup_amt > 0) warnings.push('Discount exceeds agency markup (negative net margin).');
  if (manualPerAdult && Math.abs(manualPerAdult - Math.round(rawPerAdult)) > 500) {
    warnings.push(`Manual per-adult override (₹${manualPerAdult}) differs significantly from calculated rate (₹${Math.round(rawPerAdult)}).`);
  }

  return {
    byCategory,
    base_cost,
    markup_amt,
    tax_amt,
    selling_total,
    raw_per_adult: Math.round(rawPerAdult),
    per_adult,
    per_child,
    warnings,
  };
}
