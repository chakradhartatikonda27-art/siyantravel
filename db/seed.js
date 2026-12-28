import { getDb, withTransaction } from './database.js';
import { hashPassword } from '../src/auth.js';

const days = (arr) =>
  arr.map((s) => {
    const [t, loc, acts, meals] = s.split('|');
    return { t, loc, acts: acts.split('; '), meals };
  });

export function seedDatabase({ force = false } = {}) {
  const db = getDb();
  const existing = db.prepare('SELECT COUNT(*) AS cnt FROM users').get();
  if (existing.cnt > 0 && !force) {
    return false;
  }

  withTransaction((tx) => {
    if (force) {
      const tables = [
        'b2b_agents', 'vouchers', 'inventory_masters', 'visa_masters', 'todos',
        'excel_import_rows', 'excel_imports', 'trip_comments', 'quotation_snapshots',
        'trip_cost_items', 'quotation_options', 'trip_activities', 'trip_days', 'trips',
        'audit_logs', 'booking_allocations', 'departure_waitlist',
        'sessions', 'messages', 'conversations', 'message_templates', 'automations',
        'lead_pool', 'lead_channels', 'marketing_templates', 'marketing_campaigns',
        'opt_outs', 'coupons', 'activities', 'invoices', 'services',
        'vendor_expenses', 'vendors', 'booking_payments', 'bookings', 'quotations',
        'departures', 'customer_notes', 'customer_docs', 'customer_travellers',
        'customers', 'lead_notes', 'leads', 'appointments', 'package_days',
        'packages', 'rate_cards', 'users', 'branches', 'workspace_settings',
      ];
      for (const tbl of tables) {
        tx.exec(`DELETE FROM ${tbl};`);
      }
    }

    // 1. Workspace settings & branches
    const defaultSocial = {
      whatsapp: '918915550142',
      instagram: 'https://instagram.com/bluepeakholidays',
      youtube: 'https://youtube.com/@bluepeakholidays',
      facebook: 'https://facebook.com/bluepeakholidays',
      x: 'https://x.com/bluepeaktravel',
      linkedin: 'https://linkedin.com/company/bluepeakholidays',
    };
    tx.prepare(
      `INSERT INTO workspace_settings (id, agency_name, support_phone, support_email, office_address, gst_number, plan_name, plan_seats, social_json)
       VALUES (1, ?, ?, ?, ?, ?, ?, ?, ?)`
    ).run(
      'Blue Peak Holidays',
      '0891 555 0142',
      'hello@bluepeak.example',
      'Dwaraka Nagar, Visakhapatnam',
      '37ABCDE1234F1Z5',
      'Growth plan',
      10,
      JSON.stringify(defaultSocial)
    );

    const insertBranch = tx.prepare('INSERT INTO branches (name, location, member_count) VALUES (?, ?, ?)');
    insertBranch.run('Visakhapatnam (Head office)', 'Dwaraka Nagar', 4);
    insertBranch.run('Hyderabad', 'Madhapur', 1);

    // 2. Users
    const demoHash = hashPassword('demo123');
    const ALL_ROUTES = [
      'dashboard', 'leads', 'appointments', 'customers', 'packages', 'quotations',
      'bookings', 'trips', 'planner', 'itinerary', 'operations', 'vendors', 'finance', 'billing',
      'marketing', 'communication', 'reports', 'automation', 'workspace',
    ];
    // Update demo role grants with planner access
    const USERS = [
      ['Sravani', 'Owner', 'crown', 'owner@bluepeak.example', 'Visakhapatnam', ALL_ROUTES, 'Everything, including settings'],
      ['Kiran', 'Sales manager', 'briefcase', 'kiran@bluepeak.example', 'Visakhapatnam', ['dashboard', 'leads', 'appointments', 'customers', 'packages', 'quotations', 'bookings', 'planner', 'billing', 'marketing', 'communication', 'reports'], 'Leads, quotations, bookings, billing and marketing'],
      ['Meghana', 'Sales executive', 'headset', 'meghana@bluepeak.example', 'Hyderabad', ['dashboard', 'leads', 'appointments', 'customers', 'packages', 'quotations', 'planner', 'communication'], 'Leads, customers and quotations'],
      ['Arjun', 'Tour coordinator', 'map-pinned', 'arjun@bluepeak.example', 'Visakhapatnam', ['dashboard', 'trips', 'planner', 'itinerary', 'operations', 'vendors', 'communication'], 'Trips, itineraries and operations'],
      ['Lavanya', 'Accountant', 'calculator', 'accounts@bluepeak.example', 'Visakhapatnam', ['dashboard', 'bookings', 'finance', 'billing', 'vendors', 'reports'], 'Billing, payments, receipts and expenses'],
    ];
    const insertUser = tx.prepare(
      `INSERT INTO users (name, role, icon, email, password_hash, branch, access_json, description, status)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, 'Active')`
    );
    for (const u of USERS) {
      insertUser.run(u[0], u[1], u[2], u[3], demoHash, u[4], JSON.stringify(u[5]), u[6]);
    }

    // 3. Packages & days
    const P = [
      {
        id: 'P1', name: 'Manali Snow Escape', dest: 'Manali', region: 'Domestic', nights: 5, from: 'Delhi',
        price: 18500, cost: 13200, art: 'hill', hue: 212, scene: 'snow',
        img: 'https://images.unsplash.com/photo-1685795361557-7842f41c8977?auto=format&fit=crop&w=1200&q=80',
        gallery: [
          'https://images.unsplash.com/photo-1597167231350-d057a45dc868?auto=format&fit=crop&w=1200&q=80',
          'https://images.unsplash.com/photo-1606667544139-81e47935d769?auto=format&fit=crop&w=1200&q=80',
          'https://images.unsplash.com/photo-1616942986550-ea6469c08530?auto=format&fit=crop&w=1200&q=80',
        ],
        hotel: 'Snow Valley Resorts', transport: 'Volvo AC bus and private cab', meals: 'Breakfast and dinner',
        inc: ['Volvo tickets Delhi to Manali and back', '4 nights hotel stay', 'Solang and Atal Tunnel sightseeing', 'Tour coordinator'],
        exc: ['Paragliding and ropeway tickets', 'Lunch', 'Personal expenses'],
        days: days([
          'Overnight Volvo to Manali|Delhi|Board the bus at Majnu Ka Tilla, 6:00 pm|None',
          'Arrive and Mall Road|Manali|Check in and rest; Evening walk on Mall Road|Dinner',
          'Solang Valley|Solang|Ropeway and snow activities; Paragliding (optional)|Breakfast, Dinner',
          'Atal Tunnel and Sissu|Sissu|Drive through Atal Tunnel; Sissu waterfall stop|Breakfast, Dinner',
          'Hadimba and Old Manali|Manali|Hadimba Temple and Vashisht springs; Evening bus to Delhi|Breakfast',
          'Back in Delhi|Delhi|Arrive by 8:00 am|None',
        ]),
      },
      {
        id: 'P2', name: 'Kashmir Paradise', dest: 'Kashmir', region: 'Domestic', nights: 6, from: 'Srinagar',
        price: 27900, cost: 20400, art: 'hill', hue: 165, scene: 'lake',
        img: 'https://images.unsplash.com/photo-1768147765107-5eef8e032a62?auto=format&fit=crop&w=1200&q=80',
        gallery: [
          'https://images.unsplash.com/photo-1666545382227-4b12f19f49e6?auto=format&fit=crop&w=1200&q=80',
          'https://images.unsplash.com/photo-1666545380435-d25d4ee80d25?auto=format&fit=crop&w=1200&q=80',
          'https://images.unsplash.com/photo-1666513305469-3d398be22716?auto=format&fit=crop&w=1200&q=80',
        ],
        hotel: 'Dal View Houseboats', transport: 'Private cab', meals: 'Breakfast and dinner',
        inc: ['1 night houseboat, 5 nights hotel', 'Shikara ride on Dal Lake', 'All transfers by private cab', 'Gulmarg, Sonamarg and Pahalgam day trips'],
        exc: ['Flights', 'Gondola tickets', 'Pony rides'],
        days: days([
          'Arrive Srinagar|Srinagar|Airport pickup; Shikara ride at sunset|Dinner',
          'Sonamarg day trip|Sonamarg|Thajiwas glacier viewpoint; Riverside lunch stop|Breakfast, Dinner',
          'Gulmarg|Gulmarg|Gondola phase 1 (optional); Snow walk|Breakfast, Dinner',
          'Drive to Pahalgam|Pahalgam|Saffron fields at Pampore; Lidder river walk|Breakfast, Dinner',
          'Pahalgam valleys|Pahalgam|Aru and Betaab Valley; Free evening at the market|Breakfast, Dinner',
          'Mughal gardens|Srinagar|Nishat and Shalimar Bagh; Lal Chowk shopping|Breakfast, Dinner',
          'Departure|Srinagar|Airport drop|Breakfast',
        ]),
      },
      {
        id: 'P3', name: 'Ooty Hills Retreat', dest: 'Ooty', region: 'Domestic', nights: 3, from: 'Coimbatore',
        price: 11500, cost: 7900, art: 'hill', hue: 130, scene: 'tea',
        img: 'https://images.unsplash.com/photo-1491497895121-1334fc14d8c9?auto=format&fit=crop&w=1200&q=80',
        gallery: [
          'https://images.unsplash.com/photo-1593335663758-4da70281a917?auto=format&fit=crop&w=1200&q=80',
          'https://images.unsplash.com/photo-1455157823797-3019317cbcf0?auto=format&fit=crop&w=1200&q=80',
          'https://images.unsplash.com/photo-1674498260932-6f7d8eed6d9f?auto=format&fit=crop&w=1200&q=80',
        ],
        hotel: 'Nilgiri Greens Hotel', transport: 'Tempo traveller', meals: 'Breakfast and dinner',
        inc: ['3 nights hotel stay', 'Toy train ride to Coonoor', 'Pykara and Botanical Garden visits'],
        exc: ['Train or flight to Coimbatore', 'Boating charges', 'Lunch'],
        days: days([
          'Coimbatore to Ooty|Ooty|Pickup at Coimbatore; Botanical Garden|Dinner',
          'Toy train to Coonoor|Coonoor|Nilgiri Mountain Railway; Tea factory visit|Breakfast, Dinner',
          'Pykara|Pykara|Pykara lake and falls; Pine forest stop|Breakfast, Dinner',
          'Return|Coimbatore|Doddabetta peak; Drop at Coimbatore|Breakfast',
        ]),
      },
      {
        id: 'P4', name: 'Kodaikanal Weekend', dest: 'Kodaikanal', region: 'Domestic', nights: 2, from: 'Madurai',
        price: 8900, cost: 6100, art: 'hill', hue: 95, scene: 'forest',
        img: 'https://images.unsplash.com/photo-1692718679610-51e5fbfa2646?auto=format&fit=crop&w=1200&q=80',
        gallery: [
          'https://images.unsplash.com/photo-1564450458457-c79c95d9eb5a?auto=format&fit=crop&w=1200&q=80',
          'https://images.unsplash.com/photo-1477322524744-0eece9e79640?auto=format&fit=crop&w=1200&q=80',
          'https://images.unsplash.com/photo-1634023233766-0c16b151bfb0?auto=format&fit=crop&w=1200&q=80',
        ],
        hotel: 'Kodai Lake Stay', transport: 'Tempo traveller', meals: 'Breakfast',
        inc: ['2 nights lake-side stay', 'Pillar Rocks and Guna Caves tour', 'Transfers from Madurai'],
        exc: ['Boating and cycling', 'Lunch and dinner'],
        days: days([
          "Arrive Kodaikanal|Kodaikanal|Coaker's Walk; Boating on Kodai Lake|None",
          'Viewpoints|Kodaikanal|Pillar Rocks and Guna Caves; Pine forest|Breakfast',
          'Departure|Madurai|Silver Cascade falls; Drop at Madurai|Breakfast',
        ]),
      },
      {
        id: 'P5', name: 'Malaysia Highlights', dest: 'Malaysia', region: 'International', nights: 5, from: 'Hyderabad',
        price: 54000, cost: 41500, art: 'city', hue: 28, scene: 'city',
        img: 'https://images.unsplash.com/photo-1596422846543-75c6fc197f07?auto=format&fit=crop&w=1200&q=80',
        gallery: [
          'https://images.unsplash.com/flagged/photo-1560505455-11cee7a131b0?auto=format&fit=crop&w=1200&q=80',
          'https://images.unsplash.com/photo-1585747477409-05cf42dc112b?auto=format&fit=crop&w=1200&q=80',
          'https://images.unsplash.com/photo-1521216760840-da6be34978f4?auto=format&fit=crop&w=1200&q=80',
        ],
        hotel: '4-star city hotels', transport: 'Flights and private coach', meals: 'Breakfast',
        inc: ['Return flights from Hyderabad', 'Visa assistance', 'Kuala Lumpur, Genting and Langkawi stays', 'Airport transfers'],
        exc: ['Visa fee', 'Lunch and dinner', 'Travel insurance'],
        days: days([
          'Arrive Kuala Lumpur|Kuala Lumpur|Hotel check in; Petronas Towers photo stop|None',
          'City tour|Kuala Lumpur|Batu Caves; KL Tower and Merdeka Square|Breakfast',
          'Genting Highlands|Genting|Cable car ride; Indoor theme park (optional)|Breakfast',
          'Fly to Langkawi|Langkawi|Morning flight; Cenang Beach evening|Breakfast',
          'Langkawi|Langkawi|SkyCab and Sky Bridge; Island hopping tour|Breakfast',
          'Departure|Langkawi|Airport drop|Breakfast',
        ]),
      },
      {
        id: 'P6', name: 'Thailand Beach Trail', dest: 'Thailand', region: 'International', nights: 5, from: 'Hyderabad',
        price: 46500, cost: 35200, art: 'beach', hue: 190, scene: 'beach',
        img: 'https://images.unsplash.com/photo-1676220022985-f8de09546464?auto=format&fit=crop&w=1200&q=80',
        gallery: [
          'https://images.unsplash.com/photo-1552465011-b4e21bf6e79a?auto=format&fit=crop&w=1200&q=80',
          'https://images.unsplash.com/photo-1534008897995-27a23e859048?auto=format&fit=crop&w=1200&q=80',
          'https://images.unsplash.com/photo-1589394815804-964ed0be2eb5?auto=format&fit=crop&w=1200&q=80',
        ],
        hotel: 'Beach resorts in Phuket and Krabi', transport: 'Flights, speedboat and coach', meals: 'Breakfast',
        inc: ['Return flights from Hyderabad', '3 nights Phuket, 2 nights Krabi', 'Phi Phi and 4 Islands tours', 'Visa on arrival guidance'],
        exc: ['National park fees', 'Lunch and dinner', 'Travel insurance'],
        days: days([
          'Arrive Phuket|Phuket|Hotel check in; Patong Beach evening|None',
          'Phi Phi Islands|Phi Phi|Speedboat tour with lunch; Snorkelling at Maya Bay|Breakfast, Lunch',
          'Phuket city|Phuket|Big Buddha and Old Town; Free evening|Breakfast',
          'Transfer to Krabi|Krabi|Coach to Krabi; Ao Nang Beach sunset|Breakfast',
          '4 Islands|Krabi|Longtail boat tour; Railay Beach|Breakfast, Lunch',
          'Departure|Krabi|Airport drop|Breakfast',
        ]),
      },
    ];

    const insertPkg = tx.prepare(
      `INSERT INTO packages (id, name, dest, region, nights, from_loc, price, cost, art, hue, scene, hotel, transport, meals, inc_json, exc_json, image_url, gallery_json, custom)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0)`
    );
    const insertDay = tx.prepare(
      `INSERT INTO package_days (package_id, sort_order, title, location, acts_json, meals)
       VALUES (?, ?, ?, ?, ?, ?)`
    );
    for (const p of P) {
      insertPkg.run(
        p.id, p.name, p.dest, p.region, p.nights, p.from, p.price, p.cost,
        p.art, p.hue, p.scene, p.hotel, p.transport, p.meals,
        JSON.stringify(p.inc), JSON.stringify(p.exc), p.img, JSON.stringify(p.gallery || [])
      );
      p.days.forEach((d, idx) => {
        insertDay.run(p.id, idx, d.t, d.loc, JSON.stringify(d.acts), d.meals);
      });
    }

    // 4. Leads
    const L = [
      ['Harika Reddy', '98480 12001', 'P5', '2027-01-10', 2, 120000, 'Instagram', 'Sravani', 'Quotation Sent', '2026-12-05', '2026-11-28'],
      ['Vamsi Krishna', '98480 12002', 'P6', '2026-12-20', 4, 200000, 'WhatsApp', 'Kiran', 'Negotiation', '2026-12-04', '2026-11-20'],
      ['Lakshmi Prasanna', '98480 12003', 'P2', '2026-12-01', 4, 115000, 'Referral', 'Meghana', 'Converted', '', '2026-10-08'],
      ['Sandeep Varma', '98480 12004', 'P1', '2026-12-26', 6, 110000, 'Facebook', 'Kiran', 'New', '', '2026-12-04'],
      ['Anusha Naidu', '98480 12005', 'P3', '2026-12-24', 3, 36000, 'WhatsApp', 'Sravani', 'New', '', '2026-12-03'],
      ['Rohit Agarwal', '98480 12006', 'P1', '2027-01-15', 2, 40000, 'Google', 'Meghana', 'Contacted', '2026-12-06', '2026-12-01'],
      ['Divya Teja', '98480 12007', 'P4', '2026-12-19', 5, 45000, 'Instagram', 'Sravani', 'Interested', '2026-12-05', '2026-11-29'],
      ['Farhan Sheikh', '98480 12008', 'P6', '2027-01-22', 2, 95000, 'Website', 'Arjun', 'Follow-up', '2026-12-02', '2026-11-18'],
      ['Pooja Iyer', '98480 12009', 'P2', '2027-03-05', 4, 115000, 'Referral', 'Meghana', 'Interested', '2026-12-08', '2026-11-30'],
      ['Naveen Chowdary', '98480 12010', 'P5', '2027-02-01', 6, 330000, 'Walk-in', 'Kiran', 'Contacted', '2026-12-07', '2026-12-02'],
      ['Swathi Rao', '98480 12011', 'P3', '2026-12-28', 2, 24000, 'Facebook', 'Sravani', 'Lost', '', '2026-10-22'],
      ['Manoj Kumar', '98480 12012', 'P1', '2026-12-12', 6, 111000, 'WhatsApp', 'Kiran', 'Converted', '', '2026-11-10'],
      ['Keerthana Bhat', '98480 12013', 'P4', '2027-01-09', 4, 36000, 'Instagram', 'Arjun', 'New', '', '2026-12-04'],
      ['Imran Basha', '98480 12014', 'P2', '2027-01-18', 3, 84000, 'WhatsApp', 'Arjun', 'Quotation Sent', '2026-12-06', '2026-11-27'],
      ['Tejaswini Goud', '98480 12015', 'P6', '2027-02-10', 2, 93000, 'Instagram', 'Sravani', 'Lost', '', '2026-09-15'],
    ];
    const insertLead = tx.prepare(
      `INSERT INTO leads (id, name, phone, email, pkg_id, travel_date, pax, budget, source, owner, status, follow_up, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    );
    const insertLeadNote = tx.prepare('INSERT INTO lead_notes (lead_id, note_date, text) VALUES (?, ?, ?)');
    L.forEach((a, i) => {
      const id = 'L' + (i + 1);
      const email = a[0].toLowerCase().replace(' ', '.') + '@example.com';
      insertLead.run(id, a[0], a[1], email, a[2], a[3], a[4], a[5], a[6], a[7], a[8], a[9], a[10]);
      insertLeadNote.run(id, a[10], 'Enquiry received from ' + a[6]);
    });

    // 5. Customers
    const C = [
      ['Raghav Gupta', '98490 45001', 'Visakhapatnam', 'Window seats, vegetarian meals'],
      ['Sneha Kulkarni', '98490 45002', 'Hyderabad', 'Prefers hill stations'],
      ['Manoj Kumar', '98480 12012', 'Vijayawada', 'Group of friends, needs triple rooms'],
      ['Lakshmi Prasanna', '98480 12003', 'Visakhapatnam', 'Family with two children'],
      ['Aditya Menon', '98490 45005', 'Bengaluru', 'Honeymoon couple'],
      ['Bhavana Reddy', '98490 45006', 'Guntur', 'Office team outing'],
      ['Charan Dasari', '98490 45007', 'Visakhapatnam', 'Early check in when possible'],
      ['Nikhil Jain', '98490 45008', 'Hyderabad', 'Jain meals required'],
    ];
    const insertCust = tx.prepare('INSERT INTO customers (id, name, phone, email, city, prefs) VALUES (?, ?, ?, ?, ?, ?)');
    const insertTrav = tx.prepare('INSERT INTO customer_travellers (customer_id, name, relation, verified) VALUES (?, ?, ?, ?)');
    const insertDoc = tx.prepare('INSERT INTO customer_docs (customer_id, doc_name, received, expiry_date) VALUES (?, ?, ?, ?)');
    C.forEach((a, i) => {
      const id = 'C' + (i + 1);
      const email = a[0].toLowerCase().replace(' ', '.') + '@example.com';
      insertCust.run(id, a[0], a[1], email, a[2], a[3]);
      insertTrav.run(id, a[0], 'Self', 1);
      insertTrav.run(id, a[0].split(' ')[0] + "'s co-traveller", i % 2 ? 'Friend' : 'Spouse', i % 3 !== 0 ? 1 : 0);
      insertDoc.run(id, 'Aadhaar card', 1, '');
      insertDoc.run(id, 'Passport', i % 2 === 0 ? 1 : 0, i === 0 ? '2027-03-20' : i % 2 === 0 ? '2030-08-15' : '');
      insertDoc.run(id, 'Passport photo', i % 3 !== 1 ? 1 : 0, '');
    });

    // 6. Departures
    const D = [
      ['P2', '2026-12-01', 8, 'Arjun', 0],
      ['P4', '2026-12-03', 8, 'Meghana', 0],
      ['P1', '2026-12-12', 10, 'Kiran', 2],
      ['P6', '2026-12-20', 10, 'Arjun', 0],
      ['P3', '2026-12-24', 12, 'Meghana', 0],
      ['P5', '2027-01-10', 8, 'Kiran', 0],
      ['P1', '2026-10-18', 10, 'Kiran', 0],
      ['P3', '2026-08-14', 12, 'Meghana', 0],
    ];
    const insertDep = tx.prepare(
      'INSERT INTO departures (id, pkg_id, start_date, capacity, coordinator, waitlist, checks_json) VALUES (?, ?, ?, ?, ?, ?, ?)'
    );
    D.forEach((a, i) => insertDep.run('D' + (i + 1), a[0], a[1], a[2], a[3], a[4], '{}'));

    // 7. Bookings & chronological receipt numbers
    const B = [
      ['BK-1031', 'C1', 'P3', 'D8', 4, 46000, '2026-07-12', [['2026-07-12', 15000, 'UPI'], ['2026-08-05', 31000, 'Bank transfer']]],
      ['BK-1034', 'C2', 'P1', 'D7', 2, 37000, '2026-09-08', [['2026-09-08', 10000, 'UPI'], ['2026-10-10', 27000, 'UPI']]],
      ['BK-1036', 'C3', 'P1', 'D7', 5, 92500, '2026-09-20', [['2026-09-20', 30000, 'Bank transfer'], ['2026-10-12', 62500, 'Bank transfer']]],
      ['BK-1038', 'C4', 'P2', 'D1', 4, 111600, '2026-10-15', [['2026-10-15', 40000, 'UPI'], ['2026-11-20', 71600, 'Bank transfer']]],
      ['BK-1039', 'C5', 'P2', 'D1', 2, 55800, '2026-10-28', [['2026-10-28', 20000, 'Card'], ['2026-11-25', 30000, 'UPI']]],
      ['BK-1040', 'C6', 'P4', 'D2', 6, 53400, '2026-11-10', [['2026-11-10', 20000, 'Cash'], ['2026-11-30', 33400, 'UPI']]],
      ['BK-1041', 'C7', 'P1', 'D3', 4, 74000, '2026-11-18', [['2026-11-18', 25000, 'UPI']]],
      ['BK-1042', 'C1', 'P6', 'D4', 4, 186000, '2026-11-22', [['2026-11-22', 60000, 'Bank transfer'], ['2026-12-01', 50000, 'Bank transfer']]],
      ['BK-1043', 'C8', 'P5', 'D6', 2, 108000, '2026-12-01', [['2026-12-01', 30000, 'Card']]],
      ['BK-1044', 'C2', 'P3', 'D5', 3, 34500, '2026-12-02', [['2026-12-02', 10000, 'UPI']]],
      ['BK-1045', 'C3', 'P1', 'D3', 6, 111000, '2026-11-25', [['2026-11-25', 40000, 'Bank transfer']]],
    ];
    const insertBk = tx.prepare(
      `INSERT INTO bookings (id, cust_id, pkg_id, dep_id, travel_date, pax, total, booked_at, status, refund)
       VALUES (?, ?, ?, ?, NULL, ?, ?, ?, 'Confirmed', 0)`
    );
    const allPays = [];
    for (const b of B) {
      insertBk.run(b[0], b[1], b[2], b[3], b[4], b[5], b[6]);
      for (const p of b[7]) {
        allPays.push({ booking_id: b[0], d: p[0], a: p[1], m: p[2] });
      }
    }
    allPays.sort((a, b) => (a.d < b.d ? -1 : 1));
    let rcN = 1000;
    const insertPay = tx.prepare(
      'INSERT INTO booking_payments (receipt_no, booking_id, pay_date, amount, mode) VALUES (?, ?, ?, ?, ?)'
    );
    for (const p of allPays) {
      insertPay.run('RC-' + (++rcN), p.booking_id, p.d, p.a, p.m);
    }

    // 8. Vendors & expenses
    const V = [
      ['Snow Valley Resorts', 'Hotel', 'Manali', '98111 30001'],
      ['Himalayan Volvo Travels', 'Bus operator', 'Delhi', '98111 30002'],
      ['Dal View Houseboats', 'Hotel', 'Srinagar', '98111 30003'],
      ['Kashmir Cab Union', 'Cab operator', 'Srinagar', '98111 30004'],
      ['Nilgiri Greens Hotel', 'Hotel', 'Ooty', '98111 30005'],
      ['Kodai Lake Stay', 'Hotel', 'Kodaikanal', '98111 30006'],
      ['Siam Island Tours', 'Activity provider', 'Phuket', '+66 80 555 0107'],
      ['KL City Guides', 'Local guide', 'Kuala Lumpur', '+60 12 555 0108'],
    ];
    const insertVen = tx.prepare('INSERT INTO vendors (id, name, type, city, phone) VALUES (?, ?, ?, ?, ?)');
    V.forEach((a, i) => insertVen.run('V' + (i + 1), a[0], a[1], a[2], a[3]));

    const E = [
      ['2026-08-10', 'V5', 'D8', 26000, 26000],
      ['2026-10-14', 'V1', 'D7', 58000, 58000],
      ['2026-10-14', 'V2', 'D7', 31000, 31000],
      ['2026-11-26', 'V3', 'D1', 72000, 50000],
      ['2026-11-28', 'V4', 'D1', 38000, 20000],
      ['2026-11-29', 'V6', 'D2', 30000, 15000],
      ['2026-12-02', 'V1', 'D3', 80000, 30000],
      ['2026-12-02', 'V2', 'D3', 42000, 0],
      ['2026-12-03', 'V7', 'D4', 95000, 40000],
    ];
    const insertExp = tx.prepare(
      'INSERT INTO vendor_expenses (id, exp_date, vendor_id, dep_id, billed, paid) VALUES (?, ?, ?, ?, ?, ?)'
    );
    E.forEach((a, i) => insertExp.run('E' + (i + 1), a[0], a[1], a[2], a[3], a[4]));

    // 9. Quotations (linked to Leads)
    const Q = [
      { id: 'Q-2050', name: 'Lakshmi Prasanna', phone: '98480 12003', pkg: 'P2', pax: 4, date: '2026-12-01', total: 111600, status: 'Accepted', v: 1, d: '2026-10-12', done: 1, lead: 'L3' },
      { id: 'Q-2051', name: 'Harika Reddy', phone: '98480 12001', pkg: 'P5', pax: 2, date: '2027-01-10', total: 113400, status: 'Sent', v: 1, d: '2026-12-01', done: 0, lead: 'L1' },
      { id: 'Q-2052', name: 'Vamsi Krishna', phone: '98480 12002', pkg: 'P6', pax: 4, date: '2026-12-20', total: 189000, status: 'Viewed', v: 2, d: '2026-12-02', done: 0, lead: 'L2' },
      { id: 'Q-2053', name: 'Imran Basha', phone: '98480 12014', pkg: 'P2', pax: 3, date: '2027-01-18', total: 87885, status: 'Sent', v: 1, d: '2026-11-29', done: 0, lead: 'L14' },
    ];
    const insertQ = tx.prepare(
      `INSERT INTO quotations (id, name, phone, pkg_id, pax, travel_date, add_json, disc, gst, terms, total, status, version, created_at, done, lead_id)
       VALUES (?, ?, ?, ?, ?, ?, '{}', 0, 5, '30% advance to confirm, balance 7 days before travel.', ?, ?, ?, ?, ?, ?)`
    );
    for (const q of Q) {
      insertQ.run(q.id, q.name, q.phone, q.pkg, q.pax, q.date, q.total, q.status, q.v, q.d, q.done, q.lead);
    }

    // 10. Activities
    const ACT = [
      ['Payment of ₹10,000 received for BK-1044', '2 Dec, 4:10 pm', 'indian-rupee'],
      ['Quotation Q-2052 viewed by Vamsi Krishna', '2 Dec, 1:32 pm', 'eye'],
      ['Booking BK-1043 created for Nikhil Jain', '1 Dec, 11:05 am', 'ticket'],
      ['Kashmir group departed with 6 travellers', '1 Dec, 6:00 am', 'plane-takeoff'],
    ];
    const insertAct = tx.prepare('INSERT INTO activities (text, when_label, icon) VALUES (?, ?, ?)');
    // Insert in reverse so newest (index 0) gets highest id
    for (let i = ACT.length - 1; i >= 0; i--) {
      insertAct.run(ACT[i][0], ACT[i][1], ACT[i][2]);
    }

    // 11. Conversations & messages
    const CONV = [
      {
        id: 'M1', name: 'Vamsi Krishna', ch: 'WhatsApp',
        msgs: [
          { me: 0, t: 'Hi, can you do Thailand for 4 people under 1.9 lakh?', w: '10:02 am' },
          { me: 1, t: 'Hello Vamsi garu. Yes, I have shared a revised quotation with Krabi included.', w: '10:15 am' },
          { me: 0, t: 'Looks good. Is the Phi Phi tour included?', w: '10:21 am' },
        ],
      },
      {
        id: 'M2', name: 'Charan Dasari', ch: 'WhatsApp',
        msgs: [
          { me: 1, t: 'Reminder: balance of ₹49,000 for your Manali trip is due before 8 Dec.', w: 'Yesterday' },
          { me: 0, t: 'Will pay by Saturday.', w: 'Yesterday' },
        ],
      },
      {
        id: 'M3', name: 'Harika Reddy', ch: 'Email',
        msgs: [{ me: 1, t: 'Please find your Malaysia quotation Q-2051 attached.', w: '1 Dec' }],
      },
      {
        id: 'M4', name: 'Lakshmi Prasanna', ch: 'WhatsApp',
        msgs: [{ me: 0, t: 'Reached Gulmarg. Hotel is lovely, thank you!', w: '3 Dec' }],
      },
    ];
    const insertConv = tx.prepare('INSERT INTO conversations (id, customer_name, channel) VALUES (?, ?, ?)');
    const insertMsg = tx.prepare('INSERT INTO messages (conv_id, is_me, text, when_label) VALUES (?, ?, ?, ?)');
    for (const c of CONV) {
      insertConv.run(c.id, c.name, c.ch);
      for (const m of c.msgs) {
        insertMsg.run(c.id, m.me ? 1 : 0, m.t, m.w);
      }
    }

    // 12. Message templates & automations
    const TPL = [
      ['Booking confirmation', 'Hi {{name}}, your booking is confirmed. Booking ID: {{booking}}. We will share the itinerary shortly.'],
      ['Payment reminder', 'Hi {{name}}, a balance of {{amount}} is pending for your trip. You can pay by UPI or bank transfer.'],
      ['Follow-up', 'Hi {{name}}, just checking if you had a chance to look at the package we shared. Happy to adjust it.'],
      ['Trip update', 'Hi {{name}}, your pickup tomorrow is at {{time}}. Your coordinator will call you 30 minutes before.'],
      ['Travel instructions', 'Hi {{name}}, please carry a photo ID, warm clothes and any regular medicines for the trip.'],
      ['Feedback request', 'Hi {{name}}, welcome back! We would love to hear how your trip went.'],
    ];
    const insertTpl = tx.prepare('INSERT INTO message_templates (name, body) VALUES (?, ?)');
    for (const t of TPL) insertTpl.run(t[0], t[1]);

    const AUTO = [
      ['New enquiry received', 'Send welcome message with the package brochure', 'WhatsApp', 1],
      ['Quotation not opened for 2 days', 'Remind the assigned employee to follow up', 'In-app', 1],
      ['Booking confirmed', 'Send booking confirmation and receipt', 'WhatsApp and email', 1],
      ['Balance due in 7 days', 'Send payment reminder to the customer', 'WhatsApp', 1],
      ['1 day before departure', 'Send travel instructions and coordinator contact', 'WhatsApp', 0],
      ['Trip completed', 'Ask for feedback and a review', 'WhatsApp', 0],
      ['Customer selects package on website', 'Create WhatsApp lead in CRM and send instant brochure + seasonal tip', 'WhatsApp', 1],
    ];
    const insertAuto = tx.prepare('INSERT INTO automations (trigger_text, action_text, channel, enabled) VALUES (?, ?, ?, ?)');
    for (const a of AUTO) insertAuto.run(a[0], a[1], a[2], a[3]);

    // 13. Services & POS Invoices
    const SVC = [
      ['Visa assistance', 3500, 'stamp', 'per person'],
      ['Travel insurance', 450, 'shield-check', 'per person'],
      ['Flight booking fee', 500, 'plane', 'per ticket'],
      ['Train ticket booking', 150, 'train-front', 'per ticket'],
      ['Airport cab transfer', 2500, 'car', 'per trip'],
      ['Hotel room night', 3200, 'bed', 'per night'],
      ['Sightseeing day tour', 1800, 'binoculars', 'per person'],
      ['Forex card service', 300, 'wallet-cards', 'per card'],
    ];
    const insertSvc = tx.prepare('INSERT INTO services (id, name, price, icon, unit) VALUES (?, ?, ?, ?, ?)');
    SVC.forEach((a, i) => insertSvc.run('S' + (i + 1), a[0], a[1], a[2], a[3]));

    const mkInv = (id, d, cust, items, disc, gst, paid, mode, phone = '', email = '') => {
      const sub = items.reduce((s, c) => s + c.p * c.qty, 0);
      const tax = Math.round(((sub - disc) * gst) / 100);
      const total = sub - disc + tax;
      return { id, d, cust, phone, email, items, sub, disc, gst, tax, total, paid: paid ?? total, mode };
    };
    const INV = [
      mkInv('INV-1003', '2026-12-03', 'Walk-in customer', [{ n: 'Train ticket booking', p: 150, qty: 4 }, { n: 'Travel insurance', p: 450, qty: 4 }], 0, 18, null, 'Cash'),
      mkInv('INV-1002', '2026-12-01', 'Nikhil Jain', [{ n: 'Visa assistance', p: 3500, qty: 2 }, { n: 'Forex card service', p: 300, qty: 2 }], 0, 18, 5000, 'Card', '98490 45008', 'nikhil.jain@example.com'),
      mkInv('INV-1001', '2026-11-21', 'Sneha Kulkarni', [{ n: 'Airport cab transfer', p: 2500, qty: 1 }], 0, 5, null, 'UPI', '98490 45002', 'sneha.kulkarni@example.com'),
    ];
    const insertInv = tx.prepare(
      `INSERT INTO invoices (id, inv_date, cust_name, phone, email, items_json, sub, disc, gst, tax, total, paid, mode)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    );
    for (const inv of INV) {
      insertInv.run(inv.id, inv.d, inv.cust, inv.phone, inv.email, JSON.stringify(inv.items), inv.sub, inv.disc, inv.gst, inv.tax, inv.total, inv.paid, inv.mode);
    }

    // 14. Appointments
    const insertAppt = tx.prepare(
      `INSERT INTO appointments (id, name, phone, email, date, time, mode, topic, status, src)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    );
    insertAppt.run('A1', 'Pooja Iyer', '98480 12009', 'pooja.iyer@example.com', '2026-12-05', '11:30 am', 'Phone call', 'Kashmir in March for 4 people', 'Confirmed', 'Website');
    insertAppt.run('A2', 'Naveen Chowdary', '98480 12010', '', '2026-12-07', '4:00 pm', 'Office visit', 'Malaysia for a group of 6', 'Requested', 'Website');

    // 15. Marketing channels, pool, templates, campaigns, opt-outs, coupons
    const CH = [
      ['Instagram', 'instagram', 'Direct messages, reels and lead ads', 12000],
      ['YouTube', 'youtube', 'Shorts, travel vlogs and video enquiry links', 6000],
      ['Facebook', 'facebook', 'Page messages and lead ads', 8000],
      ['WhatsApp', 'message-circle', 'Chats on your business number', 0],
      ['Google', 'search', 'Google Ads lead forms and Business Profile calls', 15000],
      ['Website', 'globe', 'Enquiry and appointment forms', 0],
    ];
    const insertCh = tx.prepare('INSERT INTO lead_channels (key, icon, description, spend, enabled) VALUES (?, ?, ?, ?, 1)');
    for (const c of CH) insertCh.run(c[0], c[1], c[2], c[3]);

    const POOL = [
      ['Ritika Sharma', '98480 77001', 'P6', 2, 'Instagram', 'Instagram DM: What is the price for Thailand in February?'],
      ['Deepa Nair', '98480 77002', 'P4', 4, 'Instagram', 'Story reply: Kodaikanal weekend cost for 4?'],
      ['Karthik Reddy', '98480 77007', 'P1', 4, 'YouTube', 'YouTube Manali Vlog comment: Share January batch dates & cost'],
      ['Sonia Gupta', '98480 77008', 'P6', 2, 'YouTube', 'YouTube Shorts enquiry link: Thailand honeymoon package for 2'],
      ['Ajay Varma', '98480 77003', 'P2', 5, 'Google', 'Google Ads lead form: Kashmir family trip in January'],
      ['Mahesh Patnaik', '98480 77004', 'P5', 2, 'Google', 'Call from Google Business Profile about Malaysia'],
      ['Bindu Rao', '98480 77005', 'P3', 3, 'WhatsApp', 'WhatsApp: Please send Ooty package details'],
      ['Zoya Khan', '98480 77006', 'P1', 6, 'Facebook', 'Facebook lead ad: Manali group trip'],
    ];
    const insertPool = tx.prepare('INSERT INTO lead_pool (name, phone, pkg_id, pax, src, msg) VALUES (?, ?, ?, ?, ?, ?)');
    for (const p of POOL) insertPool.run(p[0], p[1], p[2], p[3], p[4], p[5]);

    const MT = [
      ['Festival offer', 'Hi {{name}}, this Sankranti get 10% off on our Ooty and Kodaikanal tours with code SANKRANTI10. Reply YES for the plan. Reply STOP to opt out.'],
      ['New departure', 'Hi {{name}}, a new group departure to Manali opens on 12 January with limited seats. Reply YES and we will hold one for you. Reply STOP to opt out.'],
      ['Win back', 'Hi {{name}}, still thinking about your trip? January prices are open now and we can rework the plan to your budget. Reply STOP to opt out.'],
      ['Balance reminder', 'Hi {{name}}, a gentle reminder that the balance for your trip is due before travel. You can pay by UPI, card or bank transfer.'],
      ['Review request', 'Hi {{name}}, we hope you enjoyed your trip with {{agency}}. Could you spare a minute to rate us on Google? It really helps.'],
    ];
    const insertMt = tx.prepare('INSERT INTO marketing_templates (name, body) VALUES (?, ?)');
    for (const m of MT) insertMt.run(m[0], m[1]);

    const insertCamp = tx.prepare(
      'INSERT INTO marketing_campaigns (name, audience, count, sent_date, status, read_count, reply_count) VALUES (?, ?, ?, ?, ?, ?, ?)'
    );
    insertCamp.run('Diwali early-bird offer', 'All customers', 8, '2026-10-20', 'Sent', 6, 2);
    insertCamp.run('Manali December seats', 'Open leads', 11, '2026-11-22', 'Sent', 8, 3);

    const insertOpt = tx.prepare('INSERT INTO opt_outs (phone) VALUES (?)');
    insertOpt.run('98480 12011');
    insertOpt.run('98490 45006');

    const insertCpn = tx.prepare('INSERT INTO coupons (code, val, is_pct, valid_till, used_count, active) VALUES (?, ?, ?, ?, ?, ?)');
    insertCpn.run('SANKRANTI10', 10, 1, '2027-01-20', 3, 1);
    insertCpn.run('EARLYBIRD2000', 2000, 0, '2026-12-31', 5, 1);
    insertCpn.run('FAMILY5', 5, 1, '2027-03-31', 1, 0);

    // 16. Departure waitlist, room/seat allocations & audit logs
    const insertWl = tx.prepare(
      'INSERT INTO departure_waitlist (id, dep_id, name, phone, pax, notes, status) VALUES (?, ?, ?, ?, ?, ?, ?)'
    );
    insertWl.run('WL-1', 'D3', 'Sandeep Varma', '98480 12004', 2, 'Prefers window seats in Volvo', 'Waiting');
    insertWl.run('WL-2', 'D3', 'Rohit Agarwal', '98480 12006', 2, 'Requested twin sharing room', 'Waiting');

    const insertAlloc = tx.prepare(
      'INSERT INTO booking_allocations (booking_id, traveller_name, room_no, seat_no, meal_pref) VALUES (?, ?, ?, ?, ?)'
    );
    insertAlloc.run('BK-1038', 'Lakshmi Prasanna', 'HB-101', 'Cab-1', 'Veg');
    insertAlloc.run('BK-1038', "Lakshmi's co-traveller", 'HB-101', 'Cab-1', 'Veg');
    insertAlloc.run('BK-1041', 'Charan Dasari', 'Room-204', 'Volvo-12A', 'Regular');
    insertAlloc.run('BK-1042', 'Raghav Gupta', 'Villa-04', 'Seat-14F', 'Vegetarian');

    const insertAudit = tx.prepare('INSERT INTO audit_logs (actor, action, target) VALUES (?, ?, ?)');
    insertAudit.run('Sravani', 'Initialized workspace and team roles', 'Blue Peak Holidays');
    insertAudit.run('Kiran', 'Published Q-2052 quotation v2', 'Q-2052');
    insertAudit.run('Lavanya', 'Recorded payment RC-1017 (₹10,000)', 'BK-1044');

    const insRc = tx.prepare(
      'INSERT OR IGNORE INTO rate_cards (id, kind, name, city, category, room_type, meal_plan, tariff, unit, notes) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)'
    );
    [
      ['RC1', 'hotel', 'Hotel Om International', 'Gokarna', '3 Star', 'Deluxe Room', 'CP', 8500, 'per room/night', 'Coastal Karnataka'],
      ['RC2', 'hotel', 'Sri Devi Comforts', 'Murudeshwar', '3 Star', 'Deluxe', 'CP', 6300, 'per night', 'Near temple beach'],
      ['RC3', 'hotel', 'Sri Durga Paradise', 'Udupi', '3 Star', 'Deluxe', 'CP', 5800, 'per night', 'Family stay'],
      ['RC4', 'hotel', 'The Ocean Pearl', 'Udupi', '4 Star', 'Deluxe Room', 'CP', 11500, 'per night', 'Premium city hotel'],
      ['RC5', 'hotel', 'Ocean Pearl Ujjire', 'Dharmasthala', '4 Star', 'Deluxe Room', 'CP', 11200, 'per night', 'Ujire highway stay'],
      ['RC6', 'hotel', 'Ginger Mangalore', 'Mangalore', '3 Star', 'Deluxe Room', 'CP', 12000, 'per night', 'Standard corporate stay'],
      ['RC7', 'hotel', 'Hotel Royal View', 'Jaipur', '3 Star', 'Standard', 'CP', 6500, 'per night', 'Rajasthan circuit'],
      ['RC8', 'hotel', 'Star Desert Camp', 'Jaisalmer', '3 Star', 'Swiss Tent', 'MAP', 9500, 'per night', 'Sam dunes camp'],
      ['RC9', 'vehicle', 'Innova Crysta', 'Karnataka / All', 'SUV', '6+1 AC', 'EP', 52000, 'per trip', 'Full coastal loop'],
      ['RC10', 'vehicle', 'Innova Crysta & Sedan', 'Karnataka / All', 'SUV + Sedan', '10 pax split', 'EP', 62000, 'per trip', 'Twin vehicle fleet'],
      ['RC11', 'vehicle', 'Maharaja Tempo', 'Karnataka / All', 'Tempo Traveller', '12-14 Seater Pushback', 'EP', 55000, 'per trip', 'Group tour'],
      ['RC12', 'vehicle', 'Ertiga AC', 'Rajasthan / All', 'MUV', '6 Seater', 'EP', 4200, 'per day', 'City + highway'],
    ].forEach((r) => insRc.run(...r));

    // 17. Sample Interlinked Trip Plan (TR-101) for Raghav Gupta (C1)
    tx.prepare(
      `INSERT INTO trips (id, cust_id, dest, start_city, start_date, end_date, nights, adults, children, infants, rooms, trip_type, status, created_by, assigned_to, updated_by, verified_by, verified_at, internal_notes, title)
       VALUES ('TR-101', 'C1', 'Gokarna · Udupi', 'Mangalore', '2027-01-12', '2027-01-14', 2, 4, 0, 0, 2, 'Family', 'Cost Verified', 'Sravani', 'Kiran', 'Kiran', 'Kiran', '2026-12-03', 'Vegetarian coastal family circuit with Innova AC', 'Raghav Gupta · Coastal Karnataka')`
    ).run();
    const tdIns = tx.prepare(
      'INSERT INTO trip_days (trip_id, sort_order, day_label, travel_date, programme, start_loc, end_loc, overnight, notes) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)'
    );
    const d1 = Number(tdIns.run('TR-101', 0, 'Day 1', '2027-01-12', 'Arrival Mangalore - Drive to Udupi Sri Krishna Temple', 'Mangalore', 'Udupi', 'Udupi', 'Evening Malpe Beach sunset').lastInsertRowid);
    const d2 = Number(tdIns.run('TR-101', 1, 'Day 2', '2027-01-13', 'Udupi - Murudeshwar Temple - Gokarna Om Beach', 'Udupi', 'Gokarna', 'Gokarna', 'Include Netrani viewpoint').lastInsertRowid);
    tdIns.run('TR-101', 2, 'Day 3', '2027-01-14', 'Mirjan Fort & Mangalore Drop', 'Gokarna', 'Mangalore', '', 'Evening flight departure');
    tx.prepare('INSERT INTO trip_activities (trip_day_id, title, category) VALUES (?, ?, ?)').run(d1, 'Udupi Sri Krishna Temple Darshan', 'Activity');
    tx.prepare('INSERT INTO trip_activities (trip_day_id, title, category) VALUES (?, ?, ?)').run(d2, 'Murudeshwar Gopura Lift Ticket', 'Entry Ticket');

    const optIns = tx.prepare(
      `INSERT INTO quotation_options (id, trip_id, option_name, star_category, adults, rooms, is_selected, pricing_mode, markup_type, markup_val, gst_pct, round_rule, base_cost, markup_amt, tax_amt, selling_total, per_adult)
       VALUES (?, 'TR-101', ?, ?, 4, 2, ?, 'margin_gst', 'pct', ?, 18, 'ceil100', ?, ?, ?, ?, ?)`
    );
    optIns.run('OPT-1001', '3 Star Comfort · Innova Crysta', '3 Star', 1, 12, 34300, 4116, 741, 39157, 9800);
    optIns.run('OPT-1002', '4 Star Premium · Innova Crysta', '4 Star', 0, 15, 45700, 6855, 1234, 53789, 13500);

    const ciIns = tx.prepare(
      `INSERT INTO trip_cost_items (trip_id, option_id, trip_day_id, category, rate_card_id, item_name, city, spec, meal_plan, calc_mode, qty, units, unit_rate, computed_total)
       VALUES ('TR-101', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`
    );
    ciIns.run('OPT-1001', d1, 'hotel', 'RC3', 'Sri Durga Paradise', 'Udupi', 'Deluxe', 'CP', 'nightly', 2, 1, 5800, 11600);
    ciIns.run('OPT-1001', d2, 'hotel', 'RC1', 'Hotel Om International', 'Gokarna', 'Deluxe Room', 'CP', 'nightly', 2, 1, 6350, 12700);
    ciIns.run('OPT-1001', d1, 'transport', 'RC9', 'Innova Crysta (3 Days)', 'Karnataka', '6+1 AC', 'EP', 'lump_sum', 1, 1, 10000, 10000);
    ciIns.run('OPT-1002', d1, 'hotel', 'RC4', 'The Ocean Pearl', 'Udupi', 'Deluxe Room', 'CP', 'nightly', 2, 1, 11500, 23000);
    ciIns.run('OPT-1002', d2, 'hotel', 'RC1', 'Hotel Om International', 'Gokarna', 'Sea View', 'MAP', 'nightly', 2, 1, 6350, 12700);
    ciIns.run('OPT-1002', d1, 'transport', 'RC9', 'Innova Crysta (3 Days)', 'Karnataka', '6+1 AC', 'EP', 'lump_sum', 1, 1, 10000, 10000);

    // 18. Enterprise helloGTX extensions: Todos, Visa Masters, Multi-Currency Contracting Inventory, Vouchers, B2B Sub-Agents, Overseas PAN/TCS
    tx.prepare(
      "UPDATE bookings SET pan_number = 'ABCPR1234K', pan_verified = 1, tcs_rate = 5, tcs_amt = 9000, payment_gateway_ref = 'PG-SEED-1042', payment_status = 'Partial' WHERE id = 'BK-1042'"
    ).run();

    const todoIns = tx.prepare(
      'INSERT INTO todos (id, title, owner, due_date, priority, status, entity_type, entity_id, notes) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)'
    );
    [
      ['TD1', 'Send Maldives split-stay revised quote to Harika', 'Kiran', '2026-12-04', 'High', 'Open', 'lead', 'L1', 'Check USD conversion rate before sending'],
      ['TD2', 'Collect PAN & Thailand Visa photos from Raghav', 'Meghana', '2026-12-05', 'High', 'Open', 'booking', 'BK-1042', 'TCS 5% verified'],
      ['TD3', 'Confirm Gulmarg houseboat room allotment with V3', 'Arjun', '2026-12-04', 'Normal', 'In Progress', 'departure', 'D1', '6 travellers confirmed'],
      ['TD4', 'Reconcile Balance due for Manali Dec batch', 'Lavanya', '2026-12-06', 'Normal', 'Open', 'booking', 'BK-1041', 'Send UPI payment link'],
    ].forEach((r) => todoIns.run(...r));

    const visaIns = tx.prepare(
      'INSERT INTO visa_masters (id, country, visa_type, processing_days, fee_inr, service_fee, validity, checklist_json, notes, active) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, 1)'
    );
    [
      ['VM1', 'Thailand', 'Tourist Visa-Free / TDAC', 2, 0, 1200, '60 Days', JSON.stringify(['Passport (6+ months validity)', 'Return flight ticket', 'Hotel voucher', '20,000 THB proof of funds']), 'Free entry for Indian passport holders with Digital Arrival Card'],
      ['VM2', 'Malaysia', 'MDAC & Tourist Entry', 2, 0, 1000, '30 Days', JSON.stringify(['Passport (6+ months validity)', 'Malaysia Digital Arrival Card (MDAC)', 'Return flight & hotel voucher']), 'Submit MDAC 3 days prior to arrival'],
      ['VM3', 'UAE (Dubai)', '30-Day Single Entry E-Visa', 4, 6800, 1000, '30 Days', JSON.stringify(['Passport front/back scan', 'White background photo', 'PAN card copy', 'Confirmed return flight']), 'Includes COVID/travel medical cover requirement'],
      ['VM4', 'Maldives', 'On-Arrival Free Tourist Visa', 1, 0, 800, '30 Days', JSON.stringify(['Passport (6+ months validity)', 'IMUGA Traveller Declaration', 'Confirmed resort voucher']), 'Complete IMUGA within 96 hours before arrival'],
      ['VM5', 'Schengen (Europe)', 'Short Stay Tourist Sticker Visa', 15, 8900, 3500, '90 Days', JSON.stringify(['Original Passport + old passports', '6-month stamped bank statement', '3-year ITR', 'NOC / Employment letter', 'EUR 30,000 Travel Insurance', 'Hotel & Flight itinerary']), 'VFS biometric appointment mandatory'],
    ].forEach((r) => visaIns.run(...r));

    const invIns = tx.prepare(
      `INSERT INTO inventory_masters (id, kind, name, city, country, currency, weekday_rate, weekend_rate, peak_rate, meal_plan, allotment_total, allotment_used, min_nights, promo_type, promo_val, promo_note, vendor_id, split_pair_id, notes, active)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1)`
    );
    [
      ['IM1', 'hotel', 'Centara Mirage Lagoon · Beach Villa', 'Male Atoll', 'Maldives', 'USD', 290, 340, 420, 'AI', 12, 4, 2, 'early_bird', 10, '10% off 30+ days prior', 'V7', 'IM2', 'Split-stay Ocean Beach Villa contract'],
      ['IM2', 'hotel', 'Centara Mirage Lagoon · Water Villa', 'Male Atoll', 'Maldives', 'USD', 460, 520, 620, 'AI', 8, 3, 2, 'early_bird', 12, '12% off on 2N Water Villa split', 'V7', 'IM1', 'Pair with Beach Villa for 4N Split Stay'],
      ['IM3', 'hotel', 'Patong Bay Resort & Spa', 'Phuket', 'Thailand', 'THB', 3400, 3900, 4800, 'CP', 20, 9, 2, 'bulk', 8, '8% off 3+ rooms', 'V7', '', 'Contracted block for Jan-Mar departures'],
      ['IM4', 'hotel', 'Khyber Himalayan Resort Block', 'Gulmarg', 'India', 'INR', 14500, 17000, 21000, 'MAP', 10, 6, 2, 'last_minute', 5, '5% off within 7 days', 'V3', '', 'Winter snow allotment'],
      ['IM5', 'hotel', 'Taj Malabar Resort Contract', 'Kochi', 'India', 'INR', 11200, 13400, 16500, 'CP', 15, 5, 1, 'early_bird', 10, 'Early bird contract rate', 'V5', '', 'Domestic luxury inventory'],
      ['IM6', 'sightseeing', 'Phi Phi Island Speedboat Tour (SIC)', 'Phuket', 'Thailand', 'THB', 1450, 1650, 1850, 'Lunch', 0, 0, 1, '', 0, '', 'V7', '', 'Includes National Park fee & Lunch'],
      ['IM7', 'sightseeing', 'Gondola Phase 1 & 2 Cable Car Pass', 'Gulmarg', 'India', 'INR', 1850, 1850, 2100, 'EP', 0, 0, 1, '', 0, '', 'V3', '', 'Pre-booked priority slot'],
      ['IM8', 'transfer', 'Phuket Airport <-> Hotel Private Van', 'Phuket', 'Thailand', 'THB', 1100, 1250, 1400, 'EP', 0, 0, 1, '', 0, '', 'V7', '', 'Up to 8 pax luggage van'],
      ['IM9', 'transfer', 'Male Airport <-> Resort Speedboat Transfer', 'Male', 'Maldives', 'USD', 145, 145, 165, 'EP', 0, 0, 1, '', 0, '', 'V7', '', 'Round-trip shared speedboat per adult'],
    ].forEach((r) => invIns.run(...r));

    const vchIns = tx.prepare(
      'INSERT INTO vouchers (id, booking_id, voucher_type, title, provider_name, confirmation_no, checkin_date, checkout_date, notes, shared_wa, created_by) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)'
    );
    [
      ['VCH-1001', 'BK-1038', 'Hotel & Houseboat Voucher', 'Dal Lake Deluxe Houseboat + Gulmarg Stay (4 Pax)', 'Srinagar Houseboats Co.', 'CNF-KSH-8841', '2026-12-01', '2026-12-06', 'VIP heating enabled; Breakfast & Dinner included', 1, 'Arjun'],
      ['VCH-1002', 'BK-1041', 'Volvo & Hotel Voucher', 'Delhi-Manali Volvo Seats 12A-D + Snow Peak Resort', 'Himalayan Volvo Coaches', 'CNF-MNL-4410', '2026-12-10', '2026-12-14', 'Reporting at Majnu Ka Tila 5:30 PM', 0, 'Arjun'],
      ['VCH-1003', 'BK-1042', 'International Hotel & Sightseeing Voucher', 'Phuket + Krabi 5N Resort + Phi Phi Speedboat', 'Siam DMC Holidays', 'CNF-THA-9921', '2026-12-15', '2026-12-20', 'Airport pickup placard: Mr. Raghav Gupta', 1, 'Kiran'],
    ].forEach((r) => vchIns.run(...r));

    const b2bIns = tx.prepare(
      'INSERT INTO b2b_agents (id, agency_name, contact_name, phone, email, city, gst_no, markup_pct, credit_limit, balance_due, active) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 1)'
    );
    [
      ['B2B1', 'Deccan Trails B2B Partner', 'Praveen Kumar', '98491 22001', 'desk@deccantrails.example', 'Hyderabad', '36AAACD1234F1Z2', 8, 300000, 42000],
      ['B2B2', 'Coastal Voyages Vijayawada', 'Anitha Rao', '98482 33002', 'bookings@coastalvoyages.example', 'Vijayawada', '37AAACC5678F1Z9', 10, 200000, 0],
    ].forEach((r) => b2bIns.run(...r));
  });

  return true;
}

if (process.argv[1] && process.argv[1].endsWith('seed.js')) {
  const force = process.argv.includes('--force');
  const seeded = seedDatabase({ force });
  console.log(seeded ? 'Database seeded successfully.' : 'Database already seeded (use --force to reset).');
}
