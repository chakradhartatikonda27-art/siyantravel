import { getDb } from '../../db/database.js';
import { HttpError, inr, json, readBody } from '../helpers.js';
import { hydrateSettings, loadPackages } from './bootstrap.js';

export const SEASON_THEMES = {
  none: {
    key: 'none',
    label: 'Classic Default (Off)',
    badge: 'Standard UI',
    greeting: '',
    months: 'Year-round',
    summary: 'Keeps the clean standard Yatralane design without seasonal effects or banners.',
    spots: [],
  },
  winter: {
    key: 'winter',
    label: 'Winter Snowfall',
    badge: 'Winter Special',
    greeting: 'Live snowfall & alpine escapes',
    months: 'Nov – Feb',
    summary: 'Fresh snowfall in Manali, Gulmarg & Auli with crisp blue skies and cozy mountain stays.',
    spots: [
      { name: 'Manali & Solang Valley', region: 'Domestic', mood: 'Snow & Mountains', base: 18500, days: 4, why: 'Fresh snowfall, Solang snow tubing & Rohtang/Atal Tunnel viewpoints', hotel: '4-star mountain chalet', transport: 'Volvo & private cabs' },
      { name: 'Kashmir Gulmarg Snow', region: 'Domestic', mood: 'Lakes & Houseboats', base: 27900, days: 6, why: 'Frozen Dal Lake charm, Gondola Phase-II powder snow & heated houseboats', hotel: 'Deluxe houseboat & snow resort', transport: 'Private SUV' },
      { name: 'Auli & Rishikesh Ridge', region: 'Domestic', mood: 'Snow & Mountains', base: 22000, days: 4, why: 'India’s ski slopes with Nanda Devi views & evening Ganga Aarti', hotel: 'Alpine lodge', transport: 'Haridwar private cab' },
    ],
  },
  christmas: {
    key: 'christmas',
    label: 'Christmas Holiday',
    badge: 'Christmas Magic',
    greeting: 'Holiday lights, snow & plum cake stays',
    months: 'Dec',
    summary: 'Festive pine chalets, bonfire carol evenings, church midnight glow & family winter breaks.',
    spots: [
      { name: 'Shimla & Manali White Xmas', region: 'Domestic', mood: 'Snow & Mountains', base: 21500, days: 5, why: 'Christ Church Mall Road lights, bonfire Christmas Eve & Solang snow', hotel: 'Heritage pine resort', transport: 'Chandigarh private cab' },
      { name: 'Coorg Mist & Coffee Estates', region: 'Domestic', mood: 'Hill Stations & Nature', base: 14500, days: 3, why: 'Warm estate fireplaces, estate walks, misty sunrises & family bonfires', hotel: 'Plantation bungalow', transport: 'Mysuru AC cab' },
      { name: 'Thailand Island Xmas Sun', region: 'International', mood: 'Beaches & Islands', base: 46500, days: 5, why: 'Warm tropical beach markets, Phi Phi island hopping & festive dinners', hotel: 'Beachfront 4-star hotel', transport: 'Flights & speedboat' },
    ],
  },
  newyear: {
    key: 'newyear',
    label: 'New Year Gala',
    badge: 'New Year 2027',
    greeting: 'Countdown stays, beaches & starlit camps',
    months: 'Dec – Jan',
    summary: 'Celebration-ready coastal beaches, desert gala tents & private mountain cottages.',
    spots: [
      { name: 'Goa & Gokarna Sunset Gala', region: 'Domestic', mood: 'Beaches & Islands', base: 23500, days: 4, why: 'Lively beach shacks, sunset catamaran cruises & New Year coastal vibe', hotel: 'Boutique coastal resort', transport: 'Private AC transfers' },
      { name: 'Krabi & Phuket Countdown', region: 'International', mood: 'International', base: 48500, days: 5, why: 'Private island firework skyline, night markets & warm Andaman sea', hotel: 'Island 4-star resort', transport: 'Flights & ferry' },
      { name: 'Udaipur & Jaisalmer Dunes', region: 'Domestic', mood: 'Festive Family', base: 24500, days: 4, why: 'Lake Pichola dinners followed by folk music desert camp countdown', hotel: 'Haveli & luxury Swiss tent', transport: 'Private SUV' },
    ],
  },
  summer: {
    key: 'summer',
    label: 'Summer Escapes',
    badge: 'Beat the Heat',
    greeting: 'Cool hills, lake breezes & school breaks',
    months: 'Mar – Jun',
    summary: 'Crisp mountain air, tea gardens, Himalayan passes & international family trips during school holidays.',
    spots: [
      { name: 'Ooty & Coonoor Cool Trails', region: 'Domestic', mood: 'Hill Stations & Nature', base: 11500, days: 3, why: 'Toy train through eucalyptus mist, emerald tea gardens & Pykara boating', hotel: 'Valley view cottage', transport: 'Coimbatore AC cab' },
      { name: 'Kashmir Tulip & Meadows', region: 'Domestic', mood: 'Lakes & Houseboats', base: 27900, days: 6, why: 'Blooming Pahalgam valleys, Sonamarg glaciers & pleasant 18°C days', hotel: 'Boutique hotel & houseboat', transport: 'Private Innova' },
      { name: 'Malaysia Highlands & City', region: 'International', mood: 'International', base: 54000, days: 5, why: 'Genting cool cable-car peaks, KL skyline & Batu Caves family fun', hotel: '4-star city & highland stay', transport: 'Flights & coach' },
    ],
  },
  monsoon: {
    key: 'monsoon',
    label: 'Monsoon Magic',
    badge: 'Misty Waterfalls',
    greeting: 'Clouds on every turn & roaring waterfalls',
    months: 'Jul – Sep',
    summary: 'Lush Western Ghats tea valleys, misty pine viewpoints, spice plantations & serene lake retreats.',
    spots: [
      { name: 'Kodaikanal & Pine Clouds', region: 'Domestic', mood: 'Hill Stations & Nature', base: 8900, days: 3, why: 'Coaker’s Walk floating clouds, Guna caves mist & roaring Bear Shola Falls', hotel: 'Lakefront hill hotel', transport: 'Madurai cab' },
      { name: 'Munnar & Alleppey Greens', region: 'Domestic', mood: 'Lakes & Houseboats', base: 17500, days: 4, why: 'Rain-washed emerald tea slopes, waterfalls & Ayurvedic monsoon calm', hotel: 'Tea estate & backwater stay', transport: 'Kochi private cab' },
      { name: 'Coorg & Chikmagalur Falls', region: 'Domestic', mood: 'Hill Stations & Nature', base: 15000, days: 3, why: 'Abbey Falls at peak flow, aromatic coffee estates & hot filter coffee', hotel: 'Coffee estate villa', transport: 'Bengaluru private cab' },
    ],
  },
  festive: {
    key: 'festive',
    label: 'Festive India',
    badge: 'Diwali & Dussehra',
    greeting: 'Warm lights, heritage forts & family reunions',
    months: 'Oct – Nov',
    summary: 'Golden autumn light across palaces, calm mountain valleys & celebration-packed long weekends.',
    spots: [
      { name: 'Jaipur, Jodhpur & Udaipur', region: 'Domestic', mood: 'Festive Family', base: 22900, days: 4, why: 'Illuminated palaces, festive bazaars & crisp October–November evenings', hotel: 'Heritage haveli stay', transport: 'Private AC cab' },
      { name: 'Kashmir Chinar Autumn', region: 'Domestic', mood: 'Lakes & Houseboats', base: 27900, days: 6, why: 'Crimson Chinar leaves across Nishat Gardens & calm Dal Lake reflections', hotel: 'Houseboat & boutique hotel', transport: 'Private SUV' },
      { name: 'Singapore & Kuala Lumpur', region: 'International', mood: 'International', base: 58000, days: 5, why: 'Festive Little India lights, Gardens by the Bay & Universal Studios', hotel: '4-star city centre hotel', transport: 'Flights & transfers' },
    ],
  },
};

function inferSeasonKey(inputSeason, activeSetting) {
  const s = String(inputSeason || '').trim().toLowerCase();
  if (s && s !== 'auto' && SEASON_THEMES[s] && s !== 'none') return s;
  if (activeSetting && SEASON_THEMES[activeSetting] && activeSetting !== 'none') return activeSetting;
  return 'winter';
}

function buildAiDays(spot, nights, notes) {
  const txt = String(notes || '').toLowerCase();
  const isFamily = /family|kid|child|parent|senior|elder/.test(txt);
  const isHoney = /honeymoon|couple|romantic/.test(txt);
  const isAdv = /adv|trek|ski|snow|water|raft|dive/.test(txt);
  const city = spot.name.split('&')[0].trim();

  const out = [];
  for (let i = 0; i < nights + 1; i++) {
    if (i === 0) {
      out.push({
        t: `Arrive & scenic check-in at ${city}`,
        loc: city,
        meals: 'Dinner',
        acts: [
          `Private pickup and relaxed scenic drive to ${city}`,
          isHoney ? 'Welcome floral arrangement & sunset viewpoint tea' : 'Check-in, evening local promenade walk & orientation',
        ],
      });
    } else if (i === nights) {
      out.push({
        t: `Morning souvenirs & return journey from ${city}`,
        loc: city,
        meals: 'Breakfast',
        acts: [
          'Leisure breakfast & local spice/handicraft market stop',
          'Smooth airport / railway station drop-off with coordinator assist',
        ],
      });
    } else if (i === 1) {
      out.push({
        t: isAdv ? `Signature adventure & high-altitude highlights` : `Iconic sights & seasonal photography trail`,
        loc: spot.name,
        meals: 'Breakfast and dinner',
        acts: [
          spot.why,
          isAdv ? 'Guided outdoor snow/water activity slot' : isFamily ? 'Gentle unhurried sightseeing with comfortable cafe breaks' : 'Guided golden-hour viewpoint & local food trail',
        ],
      });
    } else if (i === 2) {
      out.push({
        t: isHoney ? `Romantic private excursion & candlelight evening` : `Hidden gems, local culture & leisure time`,
        loc: spot.name,
        meals: 'Breakfast and dinner',
        acts: [
          `Offbeat scenic excursion tailored to ${spot.mood.toLowerCase()}`,
          isHoney ? 'Sunset boat / private lounge experience & candlelight dinner' : 'Cultural show or evening café hopping with free time',
        ],
      });
    } else {
      out.push({
        t: `Day ${i + 1}: Day excursion around ${spot.name}`,
        loc: spot.name,
        meals: 'Breakfast and dinner',
        acts: [
          `Full-day guided loop exploring viewpoints near ${city}`,
          'Relaxed dinner back at the stay',
        ],
      });
    }
  }
  return out;
}

export async function generateAiTravelPlan(db, body = {}) {
  const settings = hydrateSettings(db.prepare('SELECT * FROM workspace_settings WHERE id = 1').get());
  const activeTheme = settings?.season?.theme || 'none';
  const seasonKey = inferSeasonKey(body.season, activeTheme);
  const theme = SEASON_THEMES[seasonKey] || SEASON_THEMES.winter;
  const mood = String(body.mood || 'Any').trim();
  const pax = Math.max(1, Math.min(40, Number(body.pax || 2)));
  const nights = Math.max(2, Math.min(10, Number(body.nights || 4)));
  const from = String(body.from || 'Visakhapatnam').trim() || 'Visakhapatnam';
  const budgetPp = Math.max(0, Number(body.budget || 0));
  const notes = String(body.notes || '').trim();

  const pkgs = loadPackages(db).filter((p) => !p.custom);
  const seasonKeywords = {
    winter: ['manali', 'kashmir', 'snow', 'mountain'],
    christmas: ['manali', 'kashmir', 'coorg', 'thailand', 'houseboat'],
    newyear: ['thailand', 'malaysia', 'kashmir', 'krabi', 'beach'],
    summer: ['ooty', 'manali', 'kashmir', 'malaysia', 'kodaikanal'],
    monsoon: ['kodaikanal', 'ooty', 'forest', 'tea'],
    festive: ['kashmir', 'malaysia', 'thailand', 'ooty'],
  }[seasonKey] || [];

  const matchedPackages = pkgs
    .map((p) => {
      let score = 62;
      const hay = `${p.name} ${p.dest} ${p.region} ${p.scene} ${p.hotel}`.toLowerCase();
      if (seasonKeywords.some((k) => hay.includes(k))) score += 18;
      if (mood !== 'Any') {
        const ml = mood.toLowerCase();
        if (ml.includes('international') && p.region === 'International') score += 16;
        else if (ml.includes('snow') && (p.scene === 'snow' || hay.includes('manali') || hay.includes('kashmir'))) score += 16;
        else if (ml.includes('beach') && p.scene === 'beach') score += 16;
        else if (ml.includes('lake') && p.scene === 'lake') score += 16;
        else if (ml.includes('hill') && ['tea', 'forest', 'snow'].includes(p.scene)) score += 14;
      }
      if (budgetPp > 0) {
        const diffRatio = Math.abs(p.price - budgetPp) / budgetPp;
        if (p.price <= budgetPp * 1.1) score += 14;
        else if (diffRatio < 0.35) score += 6;
        else score -= 8;
      }
      score = Math.max(55, Math.min(98, score));
      const reasons = [];
      if (seasonKeywords.some((k) => hay.includes(k))) reasons.push(`Great fit for ${theme.label}`);
      if (budgetPp > 0 && p.price <= budgetPp) reasons.push(`Within ${inr(budgetPp)} pp budget`);
      else if (budgetPp > 0) reasons.push(`Around ${inr(p.price)} pp`);
      if (Math.abs(p.nights - nights) <= 1) reasons.push(`${p.nights}N matches your pace`);
      return {
        id: p.id,
        name: p.name,
        dest: p.dest,
        region: p.region,
        nights: p.nights,
        price: p.price,
        estimatedTotal: p.price * pax,
        img: p.img,
        score,
        why: reasons.join(' · ') || `${p.nights} nights · ${p.hotel}`,
      };
    })
    .sort((a, b) => b.score - a.score)
    .slice(0, 3);

  const spots = [...(theme.spots || [])]
    .map((sp) => {
      let score = 76;
      if (mood !== 'Any' && sp.mood.toLowerCase().includes(mood.toLowerCase().split(' ')[0])) score += 16;
      if (budgetPp > 0 && sp.base <= budgetPp * 1.15) score += 8;
      const adjPrice = Math.round(sp.base * (nights / Math.max(2, sp.days)));
      return { ...sp, suggestedPricePp: Math.max(7900, Math.round(adjPrice / 100) * 100), score: Math.min(99, score) };
    })
    .sort((a, b) => b.score - a.score);

  const topSpot = spots[0] || {
    name: matchedPackages[0]?.dest || 'Manali & Solang Valley',
    region: 'Domestic',
    mood: 'Hill Stations & Nature',
    base: 18500,
    suggestedPricePp: 18500,
    why: 'Balanced scenic tour for all travellers',
    hotel: '4-star mountain stay',
    transport: 'Private AC transfers',
  };

  const targetPp = budgetPp > 0 ? Math.round((budgetPp + topSpot.suggestedPricePp) / 2) : topSpot.suggestedPricePp;
  const tier = targetPp >= 42000 ? 'Signature Luxury' : targetPp >= 22000 ? 'Comfort Plus' : 'Smart Value';
  const stayPp = Math.round(targetPp * 0.38);
  const transportPp = Math.round(targetPp * 0.26);
  const sightPp = Math.round(targetPp * 0.18);
  const mealsPp = Math.round(targetPp * 0.12);
  const bufferPp = Math.max(500, targetPp - stayPp - transportPp - sightPp - mealsPp);
  const grandPp = stayPp + transportPp + sightPp + mealsPp + bufferPp;

  const budgetNote = budgetPp > 0 && budgetPp < topSpot.suggestedPricePp * 0.85
    ? `Your target (${inr(budgetPp)} pp) is tight for ${nights}N; consider shared transfers or 3-star stays to match cleanly.`
    : `${tier} budget (${inr(grandPp)} pp / ${inr(grandPp * pax)} for ${pax}) fits comfortably in ${theme.label}.`;

  let aiSummary = `${theme.label} pick from ${from}: ${topSpot.name} (${nights}N/${nights + 1}D) around ${inr(grandPp)} pp (${inr(grandPp * pax)} total for ${pax}).`;
  const days = buildAiDays(topSpot, nights, notes);

  // Optional Gemini live narrative enhancement if GEMINI_API_KEY is configured
  if (process.env.GEMINI_API_KEY) {
    try {
      const controller = new AbortController();
      const t = setTimeout(() => controller.abort(), 3500);
      const r = await fetch(
        `https://generativelanguage.googleapis.com/v1beta/models/gemini-2.0-flash:generateContent?key=${encodeURIComponent(process.env.GEMINI_API_KEY)}`,
        {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          signal: controller.signal,
          body: JSON.stringify({
            contents: [{
              parts: [{
                text: `Write a crisp 2-sentence travel advisor pitch (under 45 words, Indian Rupee ₹ currency) for a ${nights}-night ${theme.label} trip to ${topSpot.name} from ${from} for ${pax} people at roughly ${inr(grandPp)} per person. Mood: ${mood}. Notes: ${notes || 'none'}.`,
              }],
            }],
          }),
        }
      );
      clearTimeout(t);
      if (r.ok) {
        const g = await r.json();
        const txt = g?.candidates?.[0]?.content?.parts?.[0]?.text?.trim();
        if (txt) aiSummary = txt;
      }
    } catch (_) {
      // Deterministic AI fallback already prepared above
    }
  }

  return {
    season: { key: seasonKey, label: theme.label, badge: theme.badge, greeting: theme.greeting },
    inputs: { season: seasonKey, mood, budgetPp, pax, nights, from, notes },
    aiSummary,
    topDestination: topSpot,
    destinations: spots,
    matchedPackages,
    budgetBreakdown: {
      tier,
      perPerson: grandPp,
      groupTotal: grandPp * pax,
      note: budgetNote,
      items: [
        { label: 'Hotels & Stays', perPerson: stayPp, pct: 38 },
        { label: 'Flights / Transfers', perPerson: transportPp, pct: 26 },
        { label: 'Sightseeing & Activities', perPerson: sightPp, pct: 18 },
        { label: 'Meals & Permits', perPerson: mealsPp, pct: 12 },
        { label: 'Local Buffer', perPerson: bufferPp, pct: 6 },
      ],
    },
    itinerary: {
      packageTitle: `${topSpot.name} · ${theme.badge} (${nights}N)`,
      dest: topSpot.name.split('&')[0].trim(),
      region: topSpot.region,
      from,
      nights,
      price: grandPp,
      hotel: topSpot.hotel,
      transport: topSpot.transport,
      meals: 'Breakfast and dinner',
      days,
    },
  };
}

export function registerAiRoutes(router) {
  router.add('POST', '/api/public/ai-plan', async (req, res) => {
    const b = await readBody(req);
    const db = getDb();
    const plan = await generateAiTravelPlan(db, b);
    json(res, 200, { plan });
  });

  router.add(
    'POST',
    '/api/ai/plan',
    async (req, res) => {
      const b = await readBody(req);
      const db = getDb();
      const plan = await generateAiTravelPlan(db, b);
      json(res, 200, { plan });
    },
    { auth: true }
  );
}
