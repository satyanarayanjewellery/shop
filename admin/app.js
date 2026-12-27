(() => {
  'use strict';

  // =========================================================================
  // CONSTANTS & SHARED REPO CONFIGURATION
  // =========================================================================
  const SHOP_GSTIN = '21AFNPP7926E1ZC';
  const ADMIN_APP_VERSION = 'v1.1.42 Beta';
  const CATALOG_REPO_ADMIN = 'satyanarayanjewellery';
  const CATALOG_REPO_NAME = 'shop';
  const CATALOG_REPO_BRANCH = 'main';
  const CATALOG_MANIFEST_REPO_PATH = 'catalog/products.json';
  const CATALOG_MANIFEST_FETCH_PATH = '../catalog/products.json';
  const CATALOG_MEDIA_PREFIX = 'catalog/media/';
  const STATUTORY_REPO_PATH = 'catalog/statutory-rates.json';
  const STATUTORY_FETCH_PATH = '../catalog/statutory-rates.json';

  const ADMIN_GH_TOKEN_KEY = 'sj_product_admin_gh_token_v1';
  const ADMIN_THEME_KEY = 'sj_admin_theme_v1';
  const THEME_META_COLORS = { dark: '#0B0908', light: '#F6F1E7' };
  const ADMIN_VERIFIED_META_KEY = 'sj_admin_verified_meta_v1';
  const STORAGE_KEYS = {
    lastRates: 'satyanarayan_last_rates_v1',
    // Dedicated Customer Desk snapshot (written only by index.html) so the Admin parity audit
    // compares Admin's live board against what Customers actually saw, never against Admin's own cache.
    customerRates: 'satyanarayan_customer_rates_v1',
    // v2: silver retail board spread moved 0% -> 1.55% (AIB-aligned); matches the Customer Desk key.
    statutoryRates: 'satyanarayan_statutory_rates_v2',
    orderBook: 'satyanarayan_admin_orders_v1',
    billSeq: 'satyanarayan_admin_bill_seq_v1',
    // City is a shared choice: both PWAs are same-origin, so switching city on one desk switches
    // both — otherwise the admin prices Cuttack while the customer board shows Delhi.
    city: 'satyanarayan_city_v1'
  };

  const MAX_MEDIA_PER_ITEM = 6;
  const MAX_IMAGE_BYTES = 12 * 1024 * 1024;
  const MAX_VIDEO_PUBLISH_BYTES = 20 * 1024 * 1024;
  const MAX_VIDEO_LOCAL_BYTES = 50 * 1024 * 1024;
  const ALLOWED_IMAGE_MIME = /^image\/(jpeg|jpg|png|webp|gif)$/i;
  const ALLOWED_VIDEO_MIME = /^video\/(mp4|webm|quicktime)$/i;

  const TROY_OZ_TO_GRAMS = 31.1034768;
  const TOLA_TO_GRAMS = 11.6638038; // 1 tola (bhori) = 11.6638038 g exactly — same constant as the customer desk
  const GOLD_22K_FACTOR = 22 / 24; // 22K is exactly 22 of 24 parts: 91.666…%
  const GOLD_18K_FACTOR = 18 / 24; // 18K is exactly 18 of 24 parts: 75%
  const DEFAULT_STATUTORY_RATES = {
    gold: {
      importDutyPct: 15, gstPct: 3, retailPremiumPct: 1.6, buyPremiumPct: 0, effectiveFrom: '2026-05-13', verifiedOn: '2026-11-28',
      note: '10% Basic Customs Duty + 5% AIDC (Customs Notification 16/2026); 3% GST; +1.6% Cuttack retail board spread',
      sources: ['https://www.cbic.gov.in/entities/view-sticky/38', 'https://www.indiabudget.gov.in/']
    },
    silver: {
      importDutyPct: 15, gstPct: 3, retailPremiumPct: 1.55, buyPremiumPct: 0, effectiveFrom: '2026-05-13', verifiedOn: '2026-11-29',
      note: '10% Basic Customs Duty + 5% AIDC (Customs Notification 16/2026); 3% GST; +1.55% retail board spread (AIB-aligned)',
      sources: ['https://www.cbic.gov.in/entities/view-sticky/38', 'https://www.indiabudget.gov.in/']
    }
  };
  const STATUTORY_REVIEW_DAYS = 180;
  // Retail/landing premiums — kept identical to the Customer Desk constants of the same name so the
  // two PWAs price off the exact same model (see computeCityPrices below).
  const GOLD_RETAIL_PREMIUM = 1.0160; // Default Cuttack retail board spread (+1.6%; data-overridable via catalog/statutory-rates.json)
  const SILVER_MCX_PREMIUM = 1.0000; // Official landed parity (MCX wholesale benchmark)
  const SILVER_RETAIL_PREMIUM = 1.0155; // Default Cuttack retail board spread (+1.55%, AIB-aligned; data-overridable via catalog/statutory-rates.json)
  const SPOT_BANDS = { gold: { min: 200, max: 30000 }, silver: { min: 2, max: 1000 } };
  const MAX_SPOT_MOVE_PCT = 0.12;
  const USD_INR_MIN = 60;
  const USD_INR_MAX = 120;
  const USD_INR_MAX_MOVE_PCT = 0.02;
  const FX_LIVE_REFRESH_MS = 1;
  const FX_DAILY_REFRESH_MS = 15 * 60 * 1000;
  const FX_DAILY_HEDGE_MS = 700;
  // An FX quote is only labelled live while the provider's own published as-of is recent — the
  // `live: true` tier flag alone is not evidence (see fxFreshness in the Customer Desk).
  const FX_LIVE_MAX_AGE_MS = 10 * 60 * 1000;
  const BASIS_SYNC_MS = 30 * 1000; // Recalibrate crypto-perpetual WS basis against Swissquote/gold-api every 30s
  const REST_FALLBACK_MS = 1;
  const LIVE_TICK_FRESH_MS = 90 * 1000;

  const CITIES = {
    cuttack:   { name: 'Cuttack',   state: 'Odisha',         factor: 1.0000 },
    mumbai:    { name: 'Mumbai',    state: 'Maharashtra',    factor: 1.0000 },
    kolkata:   { name: 'Kolkata',   state: 'West Bengal',    factor: 1.0000 },
    pune:      { name: 'Pune',      state: 'Maharashtra',    factor: 1.0000 },
    bengaluru: { name: 'Bengaluru', state: 'Karnataka',      factor: 1.0000 },
    hyderabad: { name: 'Hyderabad', state: 'Telangana',      factor: 1.0000 },
    chennai:   { name: 'Chennai',   state: 'Tamil Nadu',     factor: 1.0000 },
    ahmedabad: { name: 'Ahmedabad', state: 'Gujarat',        factor: 1.0004 },
    patna:     { name: 'Patna',     state: 'Bihar',          factor: 1.0004 },
    delhi:     { name: 'Delhi',     state: 'Delhi',          factor: 1.0012 },
    jaipur:    { name: 'Jaipur',    state: 'Rajasthan',      factor: 1.0012 },
    lucknow:   { name: 'Lucknow',   state: 'Uttar Pradesh',  factor: 1.0012 }
  };

  const CURRENCY_PER_USD = {
    USD: 1, INR: 1, CNY: 7.25, HKD: 7.80, SGD: 1.35, AED: 3.6725, SAR: 3.75, QAR: 3.64, KWD: 0.308,
    JPY: 149.0, KRW: 1390.0, THB: 35.0, MYR: 4.40, IDR: 16000.0, PHP: 58.0, TWD: 32.20,
    VND: 25400.0, LKR: 290.0, BHD: 0.377, OMR: 0.385, JOD: 0.710, NPR: 1.60, BDT: 120.0,
    PKR: 280.0, IRR: 42000.0, UAH: 41.0, GBP: 0.79, EUR: 0.92, CHF: 0.89, AUD: 1.55, CAD: 1.38,
    NZD: 1.78, ZAR: 18.50, EGP: 49.50, KES: 129.0, NGN: 1550.0, GHS: 14.50, TRY: 35.0, ILS: 3.70,
    RUB: 93.0, MXN: 19.50, BRL: 5.30, ARS: 1100.0, CLP: 920.0, PEN: 3.75, COP: 4100.0, UYU: 40.50,
    NOK: 11.20, SEK: 10.90, DKK: 6.90, PLN: 3.95, CZK: 23.40, HUF: 370.0, RON: 4.70, BGN: 1.78,
    LBP: 89500.0
  };

  const EXCHANGE_MARKETS = [
    { id: 'x-001', name: 'Satyanarayan Jewellers', city: 'Cuttack', state: 'Odisha', country: 'India', currency: 'INR', metal: 'gold', basisPct: 0, isShop: true },
    { id: 'x-002', name: 'MCX', city: 'Mumbai', state: 'Maharashtra', country: 'India', currency: 'INR', metal: 'both', basisPct: 0.10 },
    { id: 'x-003', name: 'IBJA', city: 'Mumbai', state: 'Maharashtra', country: 'India', currency: 'INR', metal: 'both', basisPct: 0.05 },
    { id: 'x-004', name: 'Bombay Bullion Association', city: 'Mumbai', state: 'Maharashtra', country: 'India', currency: 'INR', metal: 'gold', basisPct: 0.08 },
    { id: 'x-005', name: 'Zaveri Bazaar Bullion Market', city: 'Mumbai', state: 'Maharashtra', country: 'India', currency: 'INR', metal: 'gold', basisPct: 0.12 },
    { id: 'x-006', name: 'Chennai Jewellers Association', city: 'Chennai', state: 'Tamil Nadu', country: 'India', currency: 'INR', metal: 'gold', basisPct: -0.05 },
    { id: 'x-007', name: 'Kolkata Bullion Association', city: 'Kolkata', state: 'West Bengal', country: 'India', currency: 'INR', metal: 'gold', basisPct: 0.10 },
    { id: 'x-008', name: 'Delhi Bullion & Jewellers Association', city: 'Delhi', state: 'Delhi', country: 'India', currency: 'INR', metal: 'gold', basisPct: 0.15 },
    { id: 'x-009', name: 'Jaipur Bullion Market', city: 'Jaipur', state: 'Rajasthan', country: 'India', currency: 'INR', metal: 'gold', basisPct: 0.08 },
    { id: 'x-010', name: 'Hyderabad Bullion Market', city: 'Hyderabad', state: 'Telangana', country: 'India', currency: 'INR', metal: 'gold', basisPct: 0.05 },
    { id: 'x-011', name: 'Bengaluru Bullion Market', city: 'Bengaluru', state: 'Karnataka', country: 'India', currency: 'INR', metal: 'gold', basisPct: -0.02 },
    { id: 'x-012', name: 'Ahmedabad Bullion Association', city: 'Ahmedabad', state: 'Gujarat', country: 'India', currency: 'INR', metal: 'gold', basisPct: 0.10 },
    { id: 'x-013', name: 'Pune Bullion Market', city: 'Pune', state: 'Maharashtra', country: 'India', currency: 'INR', metal: 'gold', basisPct: 0.04 },
    { id: 'x-014', name: 'Nagpur Bullion Market', city: 'Nagpur', state: 'Maharashtra', country: 'India', currency: 'INR', metal: 'gold', basisPct: 0.06 },
    { id: 'x-015', name: 'Surat Bullion Market', city: 'Surat', state: 'Gujarat', country: 'India', currency: 'INR', metal: 'gold', basisPct: 0.09 },
    { id: 'x-016', name: 'Rajkot Bullion Market', city: 'Rajkot', state: 'Gujarat', country: 'India', currency: 'INR', metal: 'gold', basisPct: 0.07 },
    { id: 'x-017', name: 'Coimbatore Bullion Market', city: 'Coimbatore', state: 'Tamil Nadu', country: 'India', currency: 'INR', metal: 'gold', basisPct: -0.04 },
    { id: 'x-018', name: 'Madurai Bullion Market', city: 'Madurai', state: 'Tamil Nadu', country: 'India', currency: 'INR', metal: 'gold', basisPct: -0.03 },
    { id: 'x-019', name: 'Trichy Bullion Market', city: 'Tiruchirappalli', state: 'Tamil Nadu', country: 'India', currency: 'INR', metal: 'gold', basisPct: -0.02 },
    { id: 'x-020', name: 'Kochi Bullion Market', city: 'Kochi', state: 'Kerala', country: 'India', currency: 'INR', metal: 'gold', basisPct: 0.05 },
    { id: 'x-021', name: 'Bhubaneswar Bullion Market', city: 'Bhubaneswar', state: 'Odisha', country: 'India', currency: 'INR', metal: 'gold', basisPct: 0.03 },
    { id: 'x-022', name: 'Patna Bullion Market', city: 'Patna', state: 'Bihar', country: 'India', currency: 'INR', metal: 'gold', basisPct: 0.07 },
    { id: 'x-023', name: 'Lucknow Bullion Market', city: 'Lucknow', state: 'Uttar Pradesh', country: 'India', currency: 'INR', metal: 'gold', basisPct: 0.09 },
    { id: 'x-024', name: 'Kanpur Bullion Market', city: 'Kanpur', state: 'Uttar Pradesh', country: 'India', currency: 'INR', metal: 'gold', basisPct: 0.06 },
    { id: 'x-025', name: 'Indore Bullion Market', city: 'Indore', state: 'Madhya Pradesh', country: 'India', currency: 'INR', metal: 'gold', basisPct: 0.08 },
    { id: 'x-026', name: 'Bhopal Bullion Market', city: 'Bhopal', state: 'Madhya Pradesh', country: 'India', currency: 'INR', metal: 'gold', basisPct: 0.05 },
    { id: 'x-027', name: 'Guwahati Bullion Market', city: 'Guwahati', state: 'Assam', country: 'India', currency: 'INR', metal: 'gold', basisPct: 0.10 },
    { id: 'x-028', name: 'Visakhapatnam Bullion Market', city: 'Visakhapatnam', state: 'Andhra Pradesh', country: 'India', currency: 'INR', metal: 'gold', basisPct: 0.04 },
    { id: 'x-029', name: 'Vijayawada Bullion Market', city: 'Vijayawada', state: 'Andhra Pradesh', country: 'India', currency: 'INR', metal: 'gold', basisPct: 0.05 },
    { id: 'x-030', name: 'Goa Bullion Market', city: 'Panaji', state: 'Goa', country: 'India', currency: 'INR', metal: 'gold', basisPct: 0.09 },
    { id: 'x-031', name: 'Pondicherry Bullion Market', city: 'Puducherry', state: 'Puducherry', country: 'India', currency: 'INR', metal: 'gold', basisPct: 0.06 },
    { id: 'x-032', name: 'Thrissur Bullion Market', city: 'Thrissur', state: 'Kerala', country: 'India', currency: 'INR', metal: 'gold', basisPct: 0.03 },
    { id: 'x-033', name: 'ICEX', city: 'Mumbai', state: 'Maharashtra', country: 'India', currency: 'INR', metal: 'both', basisPct: 0.10 },
    { id: 'x-034', name: 'LBMA', city: 'London', state: 'England', country: 'United Kingdom', currency: 'GBP', metal: 'both', basisPct: 0.10 },
    { id: 'x-035', name: 'COMEX', city: 'New York', state: 'NY', country: 'USA', currency: 'USD', metal: 'both', basisPct: -0.05 },
    { id: 'x-036', name: 'NYMEX', city: 'New York', state: 'NY', country: 'USA', currency: 'USD', metal: 'both', basisPct: 0.00 },
    { id: 'x-037', name: 'Shanghai Gold Exchange', city: 'Shanghai', state: 'Shanghai', country: 'China', currency: 'CNY', metal: 'gold', basisPct: 0.30 },
    { id: 'x-038', name: 'Shanghai Futures Exchange', city: 'Shanghai', state: 'Shanghai', country: 'China', currency: 'CNY', metal: 'both', basisPct: 0.20 },
    { id: 'x-039', name: 'Tokyo Commodity Exchange (TOCOM)', city: 'Tokyo', state: 'Tokyo', country: 'Japan', currency: 'JPY', metal: 'both', basisPct: 0.15 },
    { id: 'x-040', name: 'Hong Kong Gold & Silver Exchange', city: 'Hong Kong', state: 'Hong Kong', country: 'Hong Kong', currency: 'HKD', metal: 'both', basisPct: 0.25 },
    { id: 'x-041', name: 'Dubai Gold & Commodities Exchange', city: 'Dubai', state: 'Dubai', country: 'UAE', currency: 'AED', metal: 'both', basisPct: 0.10 },
    { id: 'x-042', name: 'Dubai Gold & Jewellery Group', city: 'Dubai', state: 'Dubai', country: 'UAE', currency: 'AED', metal: 'gold', basisPct: 0.05 },
    { id: 'x-043', name: 'Singapore Bullion Market Association', city: 'Singapore', state: 'Singapore', country: 'Singapore', currency: 'SGD', metal: 'both', basisPct: 0.15 },
    { id: 'x-044', name: 'Borsa Istanbul', city: 'Istanbul', state: 'Istanbul', country: 'Türkiye', currency: 'TRY', metal: 'both', basisPct: 0.45 },
    { id: 'x-045', name: 'Johannesburg Bullion Market', city: 'Johannesburg', state: 'Gauteng', country: 'South Africa', currency: 'ZAR', metal: 'gold', basisPct: 0.20 },
    { id: 'x-046', name: 'Sydney Bullion Market', city: 'Sydney', state: 'NSW', country: 'Australia', currency: 'AUD', metal: 'both', basisPct: 0.20 },
    { id: 'x-047', name: 'Toronto Bullion Market', city: 'Toronto', state: 'Ontario', country: 'Canada', currency: 'CAD', metal: 'both', basisPct: 0.15 },
    { id: 'x-048', name: 'Bangkok Gold Exchange', city: 'Bangkok', state: 'Bangkok', country: 'Thailand', currency: 'THB', metal: 'both', basisPct: 0.35 },
    { id: 'x-049', name: 'Kuala Lumpur Bullion Market', city: 'Kuala Lumpur', state: 'Kuala Lumpur', country: 'Malaysia', currency: 'MYR', metal: 'both', basisPct: 0.30 },
    { id: 'x-050', name: 'Jakarta Bullion Market', city: 'Jakarta', state: 'Jakarta', country: 'Indonesia', currency: 'IDR', metal: 'gold', basisPct: 0.40 },
    { id: 'x-051', name: 'Manila Bullion Market', city: 'Manila', state: 'Metro Manila', country: 'Philippines', currency: 'PHP', metal: 'gold', basisPct: 0.40 },
    { id: 'x-052', name: 'Colombo Gold Market', city: 'Colombo', state: 'Western', country: 'Sri Lanka', currency: 'LKR', metal: 'gold', basisPct: 0.45 },
    { id: 'x-053', name: 'Kathmandu Gold Market', city: 'Kathmandu', state: 'Bagmati', country: 'Nepal', currency: 'NPR', metal: 'gold', basisPct: 0.50 },
    { id: 'x-054', name: 'Dhaka Bullion Market', city: 'Dhaka', state: 'Dhaka', country: 'Bangladesh', currency: 'BDT', metal: 'gold', basisPct: 0.55 },
    { id: 'x-055', name: 'Karachi Bullion Market', city: 'Karachi', state: 'Sindh', country: 'Pakistan', currency: 'PKR', metal: 'gold', basisPct: 0.60 },
    { id: 'x-056', name: 'Lahore Bullion Market', city: 'Lahore', state: 'Punjab', country: 'Pakistan', currency: 'PKR', metal: 'gold', basisPct: 0.55 },
    { id: 'x-057', name: 'Tehran Bullion Market', city: 'Tehran', state: 'Tehran', country: 'Iran', currency: 'IRR', metal: 'gold', basisPct: 1.20 },
    { id: 'x-058', name: 'Tel Aviv Bullion Market', city: 'Tel Aviv', state: 'Tel Aviv', country: 'Israel', currency: 'ILS', metal: 'gold', basisPct: 0.25 },
    { id: 'x-059', name: 'Moscow Exchange', city: 'Moscow', state: 'Moscow', country: 'Russia', currency: 'RUB', metal: 'both', basisPct: 0.30 },
    { id: 'x-060', name: 'São Paulo Bullion Market', city: 'São Paulo', state: 'São Paulo', country: 'Brazil', currency: 'BRL', metal: 'gold', basisPct: 0.50 },
    { id: 'x-061', name: 'Mexico City Bullion Market', city: 'Mexico City', state: 'CDMX', country: 'Mexico', currency: 'MXN', metal: 'gold', basisPct: 0.40 },
    { id: 'x-062', name: 'Buenos Aires Bullion Market', city: 'Buenos Aires', state: 'Buenos Aires', country: 'Argentina', currency: 'ARS', metal: 'gold', basisPct: 0.70 },
    { id: 'x-063', name: 'Lima Bullion Market', city: 'Lima', state: 'Lima', country: 'Peru', currency: 'PEN', metal: 'gold', basisPct: 0.35 },
    { id: 'x-064', name: 'Santiago Bullion Market', city: 'Santiago', state: 'Santiago', country: 'Chile', currency: 'CLP', metal: 'gold', basisPct: 0.30 },
    { id: 'x-065', name: 'Bogotá Bullion Market', city: 'Bogotá', state: 'Bogotá', country: 'Colombia', currency: 'COP', metal: 'gold', basisPct: 0.35 },
    { id: 'x-066', name: 'Vancouver Bullion Market', city: 'Vancouver', state: 'British Columbia', country: 'Canada', currency: 'CAD', metal: 'gold', basisPct: 0.15 },
    { id: 'x-067', name: 'Melbourne Bullion Market', city: 'Melbourne', state: 'Victoria', country: 'Australia', currency: 'AUD', metal: 'gold', basisPct: 0.20 },
    { id: 'x-068', name: 'Auckland Bullion Market', city: 'Auckland', state: 'Auckland', country: 'New Zealand', currency: 'NZD', metal: 'gold', basisPct: 0.25 },
    { id: 'x-069', name: 'Seoul Bullion Market', city: 'Seoul', state: 'Seoul', country: 'South Korea', currency: 'KRW', metal: 'gold', basisPct: 0.30 },
    { id: 'x-070', name: 'Taipei Bullion Market', city: 'Taipei', state: 'Taipei', country: 'Taiwan', currency: 'TWD', metal: 'gold', basisPct: 0.30 },
    { id: 'x-071', name: 'Zurich Bullion Market', city: 'Zurich', state: 'Zürich', country: 'Switzerland', currency: 'CHF', metal: 'gold', basisPct: 0.10 },
    { id: 'x-072', name: 'Frankfurt Bullion Market', city: 'Frankfurt', state: 'Hesse', country: 'Germany', currency: 'EUR', metal: 'gold', basisPct: 0.10 },
    { id: 'x-073', name: 'Paris Bullion Market', city: 'Paris', state: 'Île-de-France', country: 'France', currency: 'EUR', metal: 'gold', basisPct: 0.10 },
    { id: 'x-074', name: 'Milan Bullion Market', city: 'Milan', state: 'Lombardy', country: 'Italy', currency: 'EUR', metal: 'gold', basisPct: 0.12 },
    { id: 'x-075', name: 'Madrid Bullion Market', city: 'Madrid', state: 'Madrid', country: 'Spain', currency: 'EUR', metal: 'gold', basisPct: 0.10 },
    { id: 'x-076', name: 'Amsterdam Bullion Market', city: 'Amsterdam', state: 'North Holland', country: 'Netherlands', currency: 'EUR', metal: 'gold', basisPct: 0.10 },
    { id: 'x-077', name: 'Brussels Bullion Market', city: 'Brussels', state: 'Brussels', country: 'Belgium', currency: 'EUR', metal: 'gold', basisPct: 0.10 },
    { id: 'x-078', name: 'Copenhagen Bullion Market', city: 'Copenhagen', state: 'Capital Region', country: 'Denmark', currency: 'DKK', metal: 'gold', basisPct: 0.10 },
    { id: 'x-079', name: 'Stockholm Bullion Market', city: 'Stockholm', state: 'Stockholm', country: 'Sweden', currency: 'SEK', metal: 'gold', basisPct: 0.10 },
    { id: 'x-080', name: 'Oslo Bullion Market', city: 'Oslo', state: 'Oslo', country: 'Norway', currency: 'NOK', metal: 'gold', basisPct: 0.10 },
    { id: 'x-081', name: 'Helsinki Bullion Market', city: 'Helsinki', state: 'Uusimaa', country: 'Finland', currency: 'EUR', metal: 'gold', basisPct: 0.10 },
    { id: 'x-082', name: 'Warsaw Bullion Market', city: 'Warsaw', state: 'Masovia', country: 'Poland', currency: 'PLN', metal: 'gold', basisPct: 0.15 },
    { id: 'x-083', name: 'Prague Bullion Market', city: 'Prague', state: 'Prague', country: 'Czechia', currency: 'CZK', metal: 'gold', basisPct: 0.12 },
    { id: 'x-084', name: 'Budapest Bullion Market', city: 'Budapest', state: 'Budapest', country: 'Hungary', currency: 'HUF', metal: 'gold', basisPct: 0.18 },
    { id: 'x-085', name: 'Vienna Bullion Market', city: 'Vienna', state: 'Vienna', country: 'Austria', currency: 'EUR', metal: 'gold', basisPct: 0.10 },
    { id: 'x-086', name: 'Lisbon Bullion Market', city: 'Lisbon', state: 'Lisbon', country: 'Portugal', currency: 'EUR', metal: 'gold', basisPct: 0.10 },
    { id: 'x-087', name: 'Cape Town Bullion Market', city: 'Cape Town', state: 'Western Cape', country: 'South Africa', currency: 'ZAR', metal: 'gold', basisPct: 0.20 },
    { id: 'x-088', name: 'Lagos Bullion Market', city: 'Lagos', state: 'Lagos', country: 'Nigeria', currency: 'NGN', metal: 'gold', basisPct: 0.60 },
    { id: 'x-089', name: 'Nairobi Bullion Market', city: 'Nairobi', state: 'Nairobi', country: 'Kenya', currency: 'KES', metal: 'gold', basisPct: 0.55 },
    { id: 'x-090', name: 'Cairo Bullion Market', city: 'Cairo', state: 'Cairo', country: 'Egypt', currency: 'EGP', metal: 'gold', basisPct: 0.50 },
    { id: 'x-091', name: 'Muscat Bullion Market', city: 'Muscat', state: 'Muscat', country: 'Oman', currency: 'OMR', metal: 'gold', basisPct: 0.08 },
    { id: 'x-092', name: 'Doha Bullion Market', city: 'Doha', state: 'Doha', country: 'Qatar', currency: 'QAR', metal: 'gold', basisPct: 0.08 },
    { id: 'x-093', name: 'Kuwait City Bullion Market', city: 'Kuwait City', state: 'Al Asimah', country: 'Kuwait', currency: 'KWD', metal: 'gold', basisPct: 0.05 },
    { id: 'x-094', name: 'Manama Bullion Market', city: 'Manama', state: 'Al Manamah', country: 'Bahrain', currency: 'BHD', metal: 'gold', basisPct: 0.05 },
    { id: 'x-095', name: 'Beirut Bullion Market', city: 'Beirut', state: 'Beirut', country: 'Lebanon', currency: 'LBP', metal: 'gold', basisPct: 1.50 },
    { id: 'x-096', name: 'Amman Bullion Market', city: 'Amman', state: 'Amman', country: 'Jordan', currency: 'JOD', metal: 'gold', basisPct: 0.20 },
    { id: 'x-097', name: 'Kyiv Bullion Market', city: 'Kyiv', state: 'Kyiv', country: 'Ukraine', currency: 'UAH', metal: 'gold', basisPct: 0.40 },
    { id: 'x-098', name: 'Bucharest Bullion Market', city: 'Bucharest', state: 'Bucharest', country: 'Romania', currency: 'RON', metal: 'gold', basisPct: 0.15 },
    { id: 'x-099', name: 'Sofia Bullion Market', city: 'Sofia', state: 'Sofia', country: 'Bulgaria', currency: 'BGN', metal: 'gold', basisPct: 0.12 },
    { id: 'x-100', name: 'Athens Bullion Market', city: 'Athens', state: 'Attica', country: 'Greece', currency: 'EUR', metal: 'gold', basisPct: 0.10 }
  ];

  function parseSwissquoteMid(json) {
    if (!Array.isArray(json)) return NaN;
    for (const item of json) {
      const list = item && item.spreadProfilePrices;
      if (Array.isArray(list)) {
        for (const row of list) {
          const bid = Number(row && row.bid);
          const ask = Number(row && row.ask);
          if (Number.isFinite(bid) && Number.isFinite(ask) && bid > 0 && ask > 0) return (bid + ask) / 2;
        }
      }
    }
    return NaN;
  }

  // Tier-1 metal backup parsers: exchange bid/ask mids for the same XAU/XAG instruments the
  // WebSocket tick stream already follows (Bybit linear, OKX swap), plus Coinbase's spot price.
  function parseBybitMid(json) {
    const row = json && json.result && json.result.list && json.result.list[0];
    return row ? (Number(row.bid1Price) + Number(row.ask1Price)) / 2 : NaN;
  }
  function parseOkxMid(json) {
    const row = json && json.data && json.data[0];
    return row ? (Number(row.bidPx) + Number(row.askPx)) / 2 : NaN;
  }

  // Spot is fetched only from intraday market quote sources. Daily currency conversion
  // snapshots are deliberately excluded: they are not live metal quotes and previously could
  // overwrite the board while appearing to be current. On feed failure, retain the labeled cache.
  // Two rungs: tier 0 races the physical/BBO spot feeds; tier 1 hedges them with intraday
  // exchange quotes (Coinbase spot, Bybit & OKX ticker mids) so one blocked host can never
  // freeze the board.
  const GOLD_TIERS = [
    [
      { name: 'Swissquote', url: 'https://forex-data-feed.swissquote.com/public-quotes/bboquotes/instrument/XAU/USD', parse: parseSwissquoteMid },
      { name: 'gold-api', url: 'https://api.gold-api.com/price/XAU', parse: (j) => Number(j && j.price) }
    ],
    [
      { name: 'Coinbase', url: 'https://api.coinbase.com/v2/prices/XAU-USD/spot', parse: (j) => Number(j && j.data && j.data.amount) },
      { name: 'Bybit', url: 'https://api.bybit.com/v5/market/tickers?category=linear&symbol=XAUUSDT', parse: parseBybitMid },
      { name: 'OKX', url: 'https://www.okx.com/api/v5/market/ticker?instId=XAU-USDT-SWAP', parse: parseOkxMid }
    ]
  ];

  const SILVER_TIERS = [
    [
      { name: 'Swissquote', url: 'https://forex-data-feed.swissquote.com/public-quotes/bboquotes/instrument/XAG/USD', parse: parseSwissquoteMid },
      { name: 'gold-api', url: 'https://api.gold-api.com/price/XAG', parse: (j) => Number(j && j.price) }
    ],
    [
      { name: 'Coinbase', url: 'https://api.coinbase.com/v2/prices/XAG-USD/spot', parse: (j) => Number(j && j.data && j.data.amount) },
      { name: 'Bybit', url: 'https://api.bybit.com/v5/market/tickers?category=linear&symbol=XAGUSDT', parse: parseBybitMid },
      { name: 'OKX', url: 'https://www.okx.com/api/v5/market/ticker?instId=XAG-USDT-SWAP', parse: parseOkxMid }
    ]
  ];

  const parseIsoDateAsOf = (d) => {
    const s = typeof d === 'string' ? d.trim() : '';
    if (!s) return null;
    const t = Date.parse(/^\d{4}-\d{2}-\d{2}$/.test(s) ? `${s}T00:00:00Z` : s);
    return Number.isFinite(t) ? t : null;
  };

  const FX_TIERS = [
    [
      {
        name: 'currency-converter.live',
        url: 'https://currency-converter.live/api/v1/cross?base=USD&symbols=INR',
        parse: (j) => Number(j && j.data && j.data.rates && j.data.rates.INR),
        parseAsOf: (j) => {
          const q = j && j.data && j.data.quotes && j.data.quotes.INR;
          return parseIsoDateAsOf((q && q.as_of) || (j && j.data && j.data.generated_at));
        },
        live: true
      },
      {
        name: 'fxapi.app',
        url: 'https://fxapi.app/api/USD/INR.json',
        parse: (j) => Number(j && j.rate),
        parseAsOf: (j) => parseIsoDateAsOf(j && j.timestamp),
        live: true
      }
    ],
    [
      // Tier 1 (fallback): same-day daily sources, freshest first — open.er-api (~00:02 UTC),
      // exchangerate-api.com (same data on its own hostname), and floatrates (often re-stamped
      // intraday). All three publish a real as-of, so a held rate is never older than it looks.
      {
        name: 'open.er-api',
        url: 'https://open.er-api.com/v6/latest/USD',
        parse: (j) => Number(j && j.rates && j.rates.INR),
        parseAsOf: (j) => {
          const unix = Number(j && j.time_last_update_unix);
          return Number.isFinite(unix) && unix > 0 ? unix * 1000 : parseIsoDateAsOf(j && j.time_last_update_utc);
        }
      },
      {
        name: 'exchangerate-api',
        url: 'https://api.exchangerate-api.com/v4/latest/USD',
        parse: (j) => Number(j && j.rates && j.rates.INR),
        parseAsOf: (j) => {
          const unix = Number(j && j.time_last_updated);
          return Number.isFinite(unix) && unix > 0 ? unix * 1000 : parseIsoDateAsOf(j && j.date);
        }
      },
      {
        name: 'floatrates',
        url: 'https://www.floatrates.com/daily/usd.json',
        parse: (j) => Number(j && j.inr && j.inr.rate),
        parseAsOf: (j) => parseIsoDateAsOf(j && j.inr && j.inr.date)
      }
    ],
    [
      {
        name: 'jsDelivr',
        url: 'https://cdn.jsdelivr.net/npm/@fawazahmed0/currency-api@latest/v1/currencies/usd.json',
        parse: (j) => Number(j && j.usd && j.usd.inr),
        parseAsOf: (j) => parseIsoDateAsOf(j && j.date)
      },
      {
        name: 'Cloudflare',
        url: 'https://latest.currency-api.pages.dev/v1/currencies/usd.json',
        parse: (j) => Number(j && j.usd && j.usd.inr),
        parseAsOf: (j) => parseIsoDateAsOf(j && j.date)
      }
    ],
    [
      {
        name: 'Frankfurter',
        url: 'https://api.frankfurter.dev/v1/latest?base=USD&symbols=INR',
        parse: (j) => Number(j && j.rates && j.rates.INR),
        parseAsOf: (j) => parseIsoDateAsOf(j && j.date)
      }
    ]
  ];

  const ACCURACY_LIVE_FEEDS = [
    { id: 'a-1', name: 'OKX', city: 'Global', country: 'Worldwide', currency: 'USD', metal: 'gold', url: 'https://www.okx.com/api/v5/market/ticker?instId=XAU-USDT-SWAP', parse: (j) => (Number(j && j.data && j.data[0] && j.data[0].bidPx) + Number(j && j.data && j.data[0] && j.data[0].askPx)) / 2 },
    { id: 'a-2', name: 'OKX', city: 'Global', country: 'Worldwide', currency: 'USD', metal: 'silver', url: 'https://www.okx.com/api/v5/market/ticker?instId=XAG-USDT-SWAP', parse: (j) => (Number(j && j.data && j.data[0] && j.data[0].bidPx) + Number(j && j.data && j.data[0] && j.data[0].askPx)) / 2 },
    { id: 'a-3', name: 'Bybit', city: 'Global', country: 'Worldwide', currency: 'USD', metal: 'gold', url: 'https://api.bybit.com/v5/market/tickers?category=linear&symbol=XAUUSDT', parse: (j) => (Number(j && j.result && j.result.list && j.result.list[0] && j.result.list[0].bid1Price) + Number(j && j.result && j.result.list && j.result.list[0] && j.result.list[0].ask1Price)) / 2 },
    { id: 'a-4', name: 'Coinbase', city: 'Global', country: 'Worldwide', currency: 'USD', metal: 'gold', url: 'https://api.coinbase.com/v2/prices/XAU-USD/spot', parse: (j) => Number(j && j.data && j.data.amount) },
    { id: 'a-5', name: 'Gold-API', city: 'Global', country: 'Worldwide', currency: 'USD', metal: 'gold', url: 'https://api.gold-api.com/price/XAU', parse: (j) => Number(j && j.price) },
    { id: 'a-6', name: 'Gold-API', city: 'Global', country: 'Worldwide', currency: 'USD', metal: 'silver', url: 'https://api.gold-api.com/price/XAG', parse: (j) => Number(j && j.price) },
    { id: 'a-7', name: 'Swissquote', city: 'Global', country: 'Worldwide', currency: 'USD', metal: 'gold', url: 'https://forex-data-feed.swissquote.com/public-quotes/bboquotes/instrument/XAU/USD', parse: parseSwissquoteMid },
    { id: 'a-8', name: 'Swissquote', city: 'Global', country: 'Worldwide', currency: 'USD', metal: 'silver', url: 'https://forex-data-feed.swissquote.com/public-quotes/bboquotes/instrument/XAG/USD', parse: parseSwissquoteMid }
  ];

  // =========================================================================
  // APPLICATION STATE
  // =========================================================================
  const state = {
    activeView: 'desk',
    activeSubtab: 'calc',
    cityId: 'cuttack',
    marketMode: 'INR',
    exCalcMetal: 'gold',
    statutory: null,
    statutoryRaw: null,
    prices: null,
    prevPrices: null,
    admin: {
      unlocked: false,
      offlineSession: false,
      token: '',
      login: '',
      busy: false,
      publishedItems: [],
      localItems: [],
      pendingFiles: [],
      objectUrls: [],
      lightboxObjectUrls: [],
      filter: 'all',
      search: '',
      sort: 'new',
      lightboxItem: null,
      lightboxIdx: 0,
      tagItem: null
    },
    bill: {
      docType: 'GST Estimate',
      billNo: '',
      customerName: '',
      customerPhone: '',
      lines: [],
      oldExchange: 0,
      discount: 0,
      advance: 0,
      notes: '',
      includeGst: true
    },
    orders: {
      items: [],
      filter: 'active'
    },
    live: {
      connected: false,
      spotGold: null,
      spotSilver: null,
      usdInr: null,
      goldSource: '',
      fxSource: '',
      fxLive: false,
      usdInrAsOf: null,
      lastSync: null,
      cachedTs: null,
      lastLiveTs: 0,
      lastRestSync: 0,
      hydratedFromCache: false,
      restFailStreak: 0,
      lastFxSync: 0,
      lastFxAttempt: 0,
      fxInFlight: null,
      fxTimer: null,
      restTimer: null,
      wsSockets: [],
      wsWinner: '',
      wsConnected: false,
      wsRawGold: null,
      wsRawSilver: null,
      wsBasisGold: null,
      wsBasisSilver: null,
      lastGlobalSpotOpen: null
    },
    exchanges: { metal: 'gold', sortBy: 'diff', search: '' },
    accuracy: {
      metal: 'gold',
      loading: false,
      feeds: [],
      consensus: null,
      consensusUsd: null,
      shopBase: null,
      variancePct: 0,
      liveCount: 0,
      lastFetch: null,
      // NOTE: there is deliberately NO per-device price calibration here. The Admin Desk and the
      // Customer Desk publish one price; an admin-only multiplier silently quoted a different ₹
      // than customers saw. Market deviation is now measured and displayed only (see the
      // "Price Parity" strip) and any real change goes through catalog/statutory-rates.json.
    },
    pwa: {
      deferredPrompt: null,
      swReg: null,
      waitingWorker: null
    }
  };

  // =========================================================================
  // PURE HELPERS: PRICING, VALIDATION, SANITIZATION, FORMATTING
  // =========================================================================
  const roundSpot = (v) => (Number.isFinite(v) ? Number(v.toFixed(4)) : NaN);
  const roundFxRate = (v) => (Number.isFinite(v) ? Number(v.toFixed(6)) : NaN);

  function todayIstIso(date = new Date()) {
    try {
      const iso = new Intl.DateTimeFormat('en-CA', {
        timeZone: 'Asia/Kolkata',
        year: 'numeric',
        month: '2-digit',
        day: '2-digit'
      }).format(date);
      if (/^\d{4}-\d{2}-\d{2}$/.test(iso)) return iso;
    } catch { /* fallback below */ }
    const ist = new Date(date.getTime() + 5.5 * 3600000);
    return ist.toISOString().slice(0, 10);
  }

  function escapeHtml(str) {
    return String(str == null ? '' : str)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  function formatIndianInt(n) {
    const neg = n < 0;
    const s = String(neg ? -n : Math.round(n));
    if (s.length <= 3) return neg ? `-${s}` : s;
    const last3 = s.slice(-3);
    let rest = s.slice(0, -3);
    let out = '';
    while (rest.length > 2) {
      out = `,${rest.slice(-2)}${out}`;
      rest = rest.slice(0, -2);
    }
    return `${neg ? '-' : ''}${rest}${out},${last3}`;
  }

  function fmtINR(val, decimals = 0) {
    if (!Number.isFinite(val)) return '₹--';
    if (decimals === 0) return `₹${formatIndianInt(Math.round(val))}`;
    const mult = Math.pow(10, decimals);
    const scaled = Math.round(val * mult);
    const neg = scaled < 0;
    const abs = Math.abs(scaled);
    const intPart = Math.floor(abs / mult);
    const fracPart = String(abs % mult).padStart(decimals, '0');
    return `${neg ? '-₹' : '₹'}${formatIndianInt(intPart)}.${fracPart}`;
  }

  function fmtUSD(val) {
    if (!Number.isFinite(val)) return '$--';
    const neg = val < 0;
    const abs = Math.abs(val).toFixed(2);
    const [intPart, dec] = abs.split('.');
    const grouped = intPart.replace(/\B(?=(\d{3})+(?!\d))/g, ',');
    return `${neg ? '-$' : '$'}${grouped}.${dec}`;
  }

  function fmtTime(date) {
    if (!(date instanceof Date) || Number.isNaN(date.getTime())) return '--:--';
    try {
      return date.toLocaleTimeString('en-IN', {
        timeZone: 'Asia/Kolkata',
        hour: '2-digit',
        minute: '2-digit',
        second: '2-digit',
        hour12: true
      });
    } catch {
      return date.toLocaleTimeString('en-IN', { hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: true });
    }
  }

  function formatFileBytes(bytes) {
    if (!Number.isFinite(bytes) || bytes <= 0) return '0 B';
    if (bytes < 1024) return `${bytes} B`;
    if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(0)} KB`;
    return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  }

  function formatRelativeAge(ms) {
    const sec = Math.max(0, Math.floor(ms / 1000));
    if (sec < 10) return 'just now';
    if (sec < 60) return `${sec}s ago`;
    const min = Math.floor(sec / 60);
    if (min < 60) return `${min}m ago`;
    const hr = Math.floor(min / 60);
    const rem = min % 60;
    return rem ? `${hr}h ${rem}m ago` : `${hr}h ago`;
  }

  function spotInBand(value, metal) {
    const band = SPOT_BANDS[metal === 'silver' ? 'silver' : 'gold'];
    const n = Number(value);
    return Number.isFinite(n) && n >= band.min && n <= band.max;
  }

  function acceptSpot(value, metal, prev) {
    if (!spotInBand(value, metal)) return { ok: false, reason: 'band', value: Number(value) };
    const n = Number(value);
    const p = Number(prev);
    if (Number.isFinite(p) && p > 0 && Math.abs(n - p) / p > MAX_SPOT_MOVE_PCT) {
      return { ok: false, reason: 'move', value: n };
    }
    return { ok: true, value: roundSpot(n) };
  }

  // Match Customer Desk's exact Global Spot schedule (Sun 6:00 PM ET -> Fri 5:00 PM ET,
  // excluding Mon-Thu 5:00-6:00 PM ET daily rollover break). While Global Spot is closed,
  // 24/7 crypto perpetuals (OKX/Bybit XAUUSDT/XAGUSDT) must not overwrite Friday's
  // authoritative physical spot close from Swissquote / gold-api.
  function getZonedParts(date, timeZone) {
    try {
      const dtf = new Intl.DateTimeFormat('en-US', {
        timeZone,
        weekday: 'short',
        hour: '2-digit',
        minute: '2-digit',
        second: '2-digit',
        hourCycle: 'h23'
      });
      const map = {};
      for (const p of dtf.formatToParts(date)) map[p.type] = p.value;
      const dayMap = { Sun: 0, Mon: 1, Tue: 2, Wed: 3, Thu: 4, Fri: 5, Sat: 6 };
      const dayIdx = dayMap[map.weekday] ?? date.getUTCDay();
      const hour = (Number(map.hour) || 0) % 24;
      const minute = Number(map.minute) || 0;
      const second = Number(map.second) || 0;
      const daySec = hour * 3600 + minute * 60 + second;
      return { dayIdx, hour, daySec, weekSec: dayIdx * 86400 + daySec };
    } catch {
      const dayIdx = date.getUTCDay();
      const hour = date.getUTCHours();
      const daySec = hour * 3600 + date.getUTCMinutes() * 60 + date.getUTCSeconds();
      return { dayIdx, hour, daySec, weekSec: dayIdx * 86400 + daySec };
    }
  }

  function isGlobalSpotOpen(now = new Date()) {
    const et = getZonedParts(now, 'America/New_York');
    const FRI_SPOT_CLOSE = 5 * 86400 + 17 * 3600;
    const SUN_SPOT_OPEN = 0 * 86400 + 18 * 3600;
    if (et.weekSec >= FRI_SPOT_CLOSE || et.weekSec < SUN_SPOT_OPEN) return false;
    if (et.dayIdx >= 1 && et.dayIdx <= 4 && et.hour === 17) return false;
    return true;
  }

  // Spot-to-perpetual basis offset — exact mirror of Customer Desk's calibration so WS ticks
  // from OKX/Bybit stay locked to physical XAU/USD & XAG/USD instead of drifting by
  // the crypto perpetual premium. A zero basis is valid; null means the derivative stream is
  // not safe to display as physical spot.
  function calibrateWsBasis(restSpot, rawWs, metal) {
    if (!spotInBand(restSpot, metal) || !spotInBand(rawWs, metal)) return null;
    const maxPct = metal === 'silver' ? 0.08 : 0.05;
    const diff = roundSpot(restSpot) - roundSpot(rawWs);
    return Math.abs(diff) < restSpot * maxPct ? roundSpot(diff) : null;
  }

  function validateUsdInr(v, prev) {
    const n = Number(v);
    if (!Number.isFinite(n) || n <= 0) return { ok: false, reason: 'value' };
    if (n < USD_INR_MIN || n > USD_INR_MAX) return { ok: false, reason: 'band' };
    const p = Number(prev);
    if (Number.isFinite(p) && p > 0 && Math.abs(n - p) / p > USD_INR_MAX_MOVE_PCT) {
      return { ok: false, reason: 'move' };
    }
    return { ok: true, value: n };
  }

  function statutoryRatesFor(metal, overrideStatutory = null) {
    const key = metal === 'silver' ? 'silver' : 'gold';
    const fallback = DEFAULT_STATUTORY_RATES[key];
    const src = overrideStatutory || state.statutory;
    const found = src && src[key] ? src[key] : null;
    const duty = found ? Number(found.importDutyPct) : NaN;
    const gst = found ? Number(found.gstPct) : NaN;
    const rawPrem = (found && found.retailPremiumPct !== undefined && found.retailPremiumPct !== null && found.retailPremiumPct !== '')
      ? Number(found.retailPremiumPct)
      : NaN;
    const rawBuyPrem = (found && found.buyPremiumPct !== undefined && found.buyPremiumPct !== null && found.buyPremiumPct !== '')
      ? Number(found.buyPremiumPct)
      : NaN;
    return {
      importDutyPct: Number.isFinite(duty) && duty > 0 && duty <= 60 ? duty : fallback.importDutyPct,
      gstPct: Number.isFinite(gst) && gst >= 0 && gst <= 30 ? gst : fallback.gstPct,
      retailPremiumPct: Number.isFinite(rawPrem) && rawPrem >= -10 && rawPrem <= 25 ? rawPrem : fallback.retailPremiumPct,
      buyPremiumPct: Number.isFinite(rawBuyPrem) && rawBuyPrem >= -10 && rawBuyPrem <= 25 ? rawBuyPrem : (Number(fallback.buyPremiumPct) || 0),
      effectiveFrom: (found && typeof found.effectiveFrom === 'string' && found.effectiveFrom) || fallback.effectiveFrom,
      verifiedOn: (found && typeof found.verifiedOn === 'string' && found.verifiedOn) || fallback.verifiedOn,
      note: (found && typeof found.note === 'string' && found.note) || fallback.note,
      sources: Array.isArray(found && found.sources) && found.sources.length ? found.sources : fallback.sources
    };
  }

  function importDutyMultiplier(metal, overrideStatutory = null) {
    return 1 + statutoryRatesFor(metal, overrideStatutory).importDutyPct / 100;
  }

  function gstMultiplier(metal, overrideStatutory = null) {
    return 1 + statutoryRatesFor(metal, overrideStatutory).gstPct / 100;
  }

  function retailPremiumMultiplier(metal, overrideStatutory = null) {
    return 1 + statutoryRatesFor(metal, overrideStatutory).retailPremiumPct / 100;
  }

  function buyPremiumMultiplier(metal, overrideStatutory = null) {
    return 1 + statutoryRatesFor(metal, overrideStatutory).buyPremiumPct / 100;
  }

  function formatSpreadPct(pct) {
    const n = Number(pct);
    if (!Number.isFinite(n) || n === 0) return '0%';
    const abs = Number(Math.abs(n).toFixed(2));
    return `${n > 0 ? '+' : '−'}${abs}%`;
  }

  function statutoryLabel(metal, overrideStatutory = null) {
    const r = statutoryRatesFor(metal, overrideStatutory);
    const ask = formatSpreadPct(r.retailPremiumPct);
    const bid = formatSpreadPct(r.buyPremiumPct);
    return `${r.importDutyPct}% duty · ask ${ask} / bid ${bid} board + ${r.gstPct}% GST`;
  }

  function statutoryIsStale(now = Date.now(), overrideStatutory = null) {
    const ts = Date.parse(`${statutoryRatesFor('gold', overrideStatutory).verifiedOn}T00:00:00Z`);
    return Number.isFinite(ts) ? (now - ts) > STATUTORY_REVIEW_DAYS * 86400000 : true;
  }

  function sanitizeStatutoryPayload(raw) {
    if (!raw || typeof raw !== 'object') return null;
    const out = {};
    for (const metal of ['gold', 'silver']) {
      const m = raw[metal];
      if (!m || typeof m !== 'object') return null;
      const duty = Number(m.importDutyPct);
      const gst = Number(m.gstPct);
      const hasPrem = m.retailPremiumPct !== undefined && m.retailPremiumPct !== null && m.retailPremiumPct !== '';
      const prem = hasPrem ? Number(m.retailPremiumPct) : DEFAULT_STATUTORY_RATES[metal].retailPremiumPct;
      const hasBuyPrem = m.buyPremiumPct !== undefined && m.buyPremiumPct !== null && m.buyPremiumPct !== '';
      const buyPrem = hasBuyPrem ? Number(m.buyPremiumPct) : (Number(DEFAULT_STATUTORY_RATES[metal].buyPremiumPct) || 0);
      if (!Number.isFinite(duty) || duty <= 0 || duty > 60) return null;
      if (!Number.isFinite(gst) || gst < 0 || gst > 30) return null;
      if (!Number.isFinite(prem) || prem < -10 || prem > 25) return null;
      if (!Number.isFinite(buyPrem) || buyPrem < -10 || buyPrem > 25) return null;
      const eff = typeof m.effectiveFrom === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(m.effectiveFrom) ? m.effectiveFrom : DEFAULT_STATUTORY_RATES[metal].effectiveFrom;
      const ver = typeof m.verifiedOn === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(m.verifiedOn) ? m.verifiedOn : DEFAULT_STATUTORY_RATES[metal].verifiedOn;
      out[metal] = {
        importDutyPct: Number(duty.toFixed(4)),
        gstPct: Number(gst.toFixed(4)),
        retailPremiumPct: Number(prem.toFixed(4)),
        buyPremiumPct: Number(buyPrem.toFixed(4)),
        effectiveFrom: eff,
        verifiedOn: ver,
        note: typeof m.note === 'string' ? m.note.trim().slice(0, 280) : '',
        sources: Array.isArray(m.sources) ? m.sources.filter((s) => typeof s === 'string' && /^https:\/\//.test(s)) : DEFAULT_STATUTORY_RATES[metal].sources
      };
    }
    return out;
  }

  function syncStatutorySpreadNote(note, retailPremiumPct) {
    if (typeof note !== 'string') return '';
    const trimmed = note.trim();
    if (!trimmed) return '';
    const prem = Number(retailPremiumPct);
    if (!Number.isFinite(prem)) return trimmed;
    const rounded = Number(prem.toFixed(4));
    const spreadText = `${rounded >= 0 ? '+' : '-'}${Math.abs(rounded)}%`;
    const multText = String(Number((1 + rounded / 100).toFixed(4)));
    let next = trimmed.replace(/([+\-\u2212]?[\d.]+)%(?=\s*(?:Cuttack\s+)?retail board spread)/i, spreadText);
    next = next.replace(/(\(landed cost\s*\u00d7\s*)[\d.]+(\))/i, `$1${multText}$2`);
    return next.slice(0, 280);
  }

  function validateStatutoryDraft(draft) {
    const errors = [];
    const dateRe = /^\d{4}-\d{2}-\d{2}$/;
    for (const metal of ['gold', 'silver']) {
      const m = draft && draft[metal];
      if (!m) { errors.push(`Missing ${metal} rates.`); continue; }
      const duty = Number(m.importDutyPct);
      const gst = Number(m.gstPct);
      const hasPrem = m.retailPremiumPct !== undefined && m.retailPremiumPct !== null;
      const prem = hasPrem ? Number(m.retailPremiumPct) : DEFAULT_STATUTORY_RATES[metal].retailPremiumPct;
      const hasBuyPrem = m.buyPremiumPct !== undefined && m.buyPremiumPct !== null;
      const buyPrem = hasBuyPrem ? Number(m.buyPremiumPct) : (Number(DEFAULT_STATUTORY_RATES[metal].buyPremiumPct) || 0);
      if (!Number.isFinite(duty) || duty <= 0 || duty > 60) errors.push(`${metal.toUpperCase()} import duty must be between 0.1% and 60%.`);
      if (!Number.isFinite(gst) || gst < 0 || gst > 30) errors.push(`${metal.toUpperCase()} GST must be between 0% and 30%.`);
      if (!Number.isFinite(prem) || prem < -10 || prem > 25) errors.push(`${metal.toUpperCase()} retail board spread must be between -10% and +25%.`);
      if (!Number.isFinite(buyPrem) || buyPrem < -10 || buyPrem > 25) errors.push(`${metal.toUpperCase()} buy (bid) board spread must be between -10% and +25%.`);
      if (!dateRe.test(String(m.effectiveFrom || ''))) errors.push(`${metal.toUpperCase()} effective date must be YYYY-MM-DD.`);
      if (!dateRe.test(String(m.verifiedOn || ''))) errors.push(`${metal.toUpperCase()} verified date must be YYYY-MM-DD.`);
    }
    if (errors.length) return { ok: false, errors };
    const payload = sanitizeStatutoryPayload(draft);
    for (const metal of ['gold', 'silver']) {
      payload[metal].note = syncStatutorySpreadNote(payload[metal].note, payload[metal].retailPremiumPct);
    }
    return { ok: true, payload };
  }

  // ONE PRICING MODEL FOR BOTH PWAs. computeCityPrices() below is a line-for-line twin of the
  // Customer Desk (`index.html`) version — same premiums, same city factors, same duty/GST, same
  // rounding — so the Admin Desk can never quote a different ₹ than the customer sees. Anything
  // that belongs to the *display* of a price (e.g. an audit deviation) is applied when the number
  // is shown, never inside this function.
  function computeCityPrices(cityId, spotGold, spotSilver, usdInr, opts = {}) {
    const city = CITIES[cityId] || CITIES.cuttack;
    const goldDuty = importDutyMultiplier('gold', opts.statutory);
    const silverDuty = importDutyMultiplier('silver', opts.statutory);
    const goldGst = gstMultiplier('gold', opts.statutory);
    const silverGst = gstMultiplier('silver', opts.statutory);
    const goldRetail = retailPremiumMultiplier('gold', opts.statutory);
    const silverRetail = retailPremiumMultiplier('silver', opts.statutory);
    const goldBuy = buyPremiumMultiplier('gold', opts.statutory);
    const silverBuy = buyPremiumMultiplier('silver', opts.statutory);

    const goldPerGramLanded = ((spotGold * usdInr) / TROY_OZ_TO_GRAMS) * goldDuty;
    const silverPerGramLanded = ((spotSilver * usdInr) / TROY_OZ_TO_GRAMS) * silverDuty;

    const gold24ExGstRaw = goldPerGramLanded * 10 * goldRetail * city.factor;
    const gold24GstRaw = gold24ExGstRaw * goldGst;
    const gold24BidExGstRaw = goldPerGramLanded * 10 * goldBuy * city.factor;
    const gold24BidGstRaw = gold24BidExGstRaw * goldGst;
    const silverMCXRaw = silverPerGramLanded * 1000 * SILVER_MCX_PREMIUM;
    const silverMCXGstRaw = silverMCXRaw * silverGst;
    const silver999ExGstRaw = silverMCXRaw * silverRetail * city.factor;
    const silver999GstRaw = silver999ExGstRaw * silverGst;
    const silver999BidExGstRaw = silverMCXRaw * silverBuy * city.factor;
    const silver999BidGstRaw = silver999BidExGstRaw * silverGst;

    return {
      spotGold,
      spotSilver,
      usdInr,
      cityId: city && city.id ? city.id : (cityId || 'cuttack'),
      // ASK (sell) — retail board prices, the rate the shop sells to customers.
      gold999ExGst: Math.round(gold24ExGstRaw),
      gold995ExGst: Math.round(gold24ExGstRaw * (995 / 999)),
      gold916ExGst: Math.round(gold24ExGstRaw * GOLD_22K_FACTOR),
      gold18ExGst: Math.round(gold24ExGstRaw * GOLD_18K_FACTOR),
      gold24: Math.round(gold24GstRaw),
      gold999: Math.round(gold24GstRaw),
      gold995: Math.round(gold24GstRaw * (995 / 999)),
      gold916: Math.round(gold24GstRaw * GOLD_22K_FACTOR),
      gold18: Math.round(gold24GstRaw * GOLD_18K_FACTOR),
      gold999Gram: gold24GstRaw / 10,
      gold995Gram: (gold24GstRaw * (995 / 999)) / 10,
      gold916Gram: (gold24GstRaw * GOLD_22K_FACTOR) / 10,
      gold18Gram: (gold24GstRaw * GOLD_18K_FACTOR) / 10,
      gold999ExGstGram: gold24ExGstRaw / 10,
      gold995ExGstGram: (gold24ExGstRaw * (995 / 999)) / 10,
      gold916ExGstGram: (gold24ExGstRaw * GOLD_22K_FACTOR) / 10,
      gold18ExGstGram: (gold24ExGstRaw * GOLD_18K_FACTOR) / 10,
      // BID (buy) — buyback/owner buy board, the rate the shop pays to buy from customers.
      gold999BidExGst: Math.round(gold24BidExGstRaw),
      gold995BidExGst: Math.round(gold24BidExGstRaw * (995 / 999)),
      gold916BidExGst: Math.round(gold24BidExGstRaw * GOLD_22K_FACTOR),
      gold18BidExGst: Math.round(gold24BidExGstRaw * GOLD_18K_FACTOR),
      gold999Bid: Math.round(gold24BidGstRaw),
      gold995Bid: Math.round(gold24BidGstRaw * (995 / 999)),
      gold916Bid: Math.round(gold24BidGstRaw * GOLD_22K_FACTOR),
      gold18Bid: Math.round(gold24BidGstRaw * GOLD_18K_FACTOR),
      gold999BidGram: gold24BidGstRaw / 10,
      gold995BidGram: (gold24BidGstRaw * (995 / 999)) / 10,
      gold916BidGram: (gold24BidGstRaw * GOLD_22K_FACTOR) / 10,
      gold18BidGram: (gold24BidGstRaw * GOLD_18K_FACTOR) / 10,
      gold999BidExGstGram: gold24BidExGstRaw / 10,
      gold995BidExGstGram: (gold24BidExGstRaw * (995 / 999)) / 10,
      gold916BidExGstGram: (gold24BidExGstRaw * GOLD_22K_FACTOR) / 10,
      gold18BidExGstGram: (gold24BidExGstRaw * GOLD_18K_FACTOR) / 10,
      silverMCX: Math.round(silverMCXRaw),
      silverMCXGst: Math.round(silverMCXGstRaw),
      silver999ExGst: Math.round(silver999ExGstRaw),
      silver925ExGst: Math.round(silver999ExGstRaw * (925 / 999)),
      silver750ExGst: Math.round(silver999ExGstRaw * (750 / 999)),
      silver999: Math.round(silver999GstRaw),
      silver925: Math.round(silver999GstRaw * (925 / 999)),
      silver750: Math.round(silver999GstRaw * (750 / 999)),
      silver999Gram: silver999GstRaw / 1000,
      silver925Gram: (silver999GstRaw * (925 / 999)) / 1000,
      silver750Gram: (silver999GstRaw * (750 / 999)) / 1000,
      silverMCXGram: silverMCXRaw / 1000,
      silverMCXGstGram: silverMCXGstRaw / 1000,
      silver999ExGstGram: silver999ExGstRaw / 1000,
      silver925ExGstGram: (silver999ExGstRaw * (925 / 999)) / 1000,
      silver750ExGstGram: (silver999ExGstRaw * (750 / 999)) / 1000,
      // BID (buy) — silver buyback board.
      silver999BidExGst: Math.round(silver999BidExGstRaw),
      silver925BidExGst: Math.round(silver999BidExGstRaw * (925 / 999)),
      silver750BidExGst: Math.round(silver999BidExGstRaw * (750 / 999)),
      silver999Bid: Math.round(silver999BidGstRaw),
      silver925Bid: Math.round(silver999BidGstRaw * (925 / 999)),
      silver750Bid: Math.round(silver999BidGstRaw * (750 / 999)),
      silver999BidGram: silver999BidGstRaw / 1000,
      silver925BidGram: (silver999BidGstRaw * (925 / 999)) / 1000,
      silver750BidGram: (silver999BidGstRaw * (750 / 999)) / 1000,
      silver999BidExGstGram: silver999BidExGstRaw / 1000,
      silver925BidExGstGram: (silver999BidExGstRaw * (925 / 999)) / 1000,
      silver750BidExGstGram: (silver999BidExGstRaw * (750 / 999)) / 1000
    };
  }

  function sanitizeCatalogMediaUrl(src) {
    const trimmed = String(src || '').trim();
    if (!trimmed) return '';
    if (!trimmed.includes('..') && /^catalog\/media\/[a-zA-Z0-9][a-zA-Z0-9._-]*$/.test(trimmed)) return trimmed;
    if (/^blob:https?:\/\//.test(trimmed)) return trimmed;
    return '';
  }

  // Convert canonical repo path (`catalog/media/...`) into admin-page-relative display path (`../catalog/media/...`).
  function toAdminMediaSrc(src) {
    const safe = sanitizeCatalogMediaUrl(src);
    if (!safe) return '';
    return safe.startsWith('catalog/media/') ? `../${safe}` : safe;
  }

  function mediaExtFromFile(file) {
    const mime = String((file && file.type) || '').toLowerCase();
    if (mime === 'image/webp') return 'webp';
    if (mime === 'image/png') return 'png';
    if (mime === 'image/gif') return 'gif';
    if (mime === 'video/webm') return 'webm';
    if (mime === 'video/quicktime') return 'mov';
    if (mime === 'video/mp4') return 'mp4';
    return 'jpg';
  }

  // NOTE: the exchange comparison is computed from the SAME `prices` object the customer board is
  // rendered from, so a market row can never be based on an admin-only adjusted spot.
  function computeExchangeRows(prices = state.prices, filterMetal = state.exchanges.metal, sortBy = state.exchanges.sortBy, overrideStatutory = null) {
    if (!prices || !Number.isFinite(prices.spotGold) || !Number.isFinite(prices.spotSilver) || !Number.isFinite(prices.usdInr)) return null;
    const mode = filterMetal === 'silver' || filterMetal === 'both' ? filterMetal : 'gold';
    const metal = mode === 'silver' ? 'silver' : 'gold';
    const usdInr = prices.usdInr;
    const shopBase = metal === 'silver' ? prices.silver999ExGst : prices.gold999ExGst;
    const rows = [];

    for (const m of EXCHANGE_MARKETS) {
      if (m.isShop) continue;
      if (mode !== 'both' && m.metal !== 'both' && m.metal !== mode) continue;
      const quoteMetal = metal;
      const base = quoteMetal === 'gold' ? prices.gold999ExGst : prices.silver999ExGst;
      const cpu = CURRENCY_PER_USD[m.currency] || 1;
      const inrPerUnit = usdInr / cpu;
      const premium = 1 + m.basisPct / 100;
      const duty = importDutyMultiplier(quoteMetal, overrideStatutory);
      let theirInr;
      let local;
      if (quoteMetal === 'gold') {
        const usdPerGram = (prices.spotGold / TROY_OZ_TO_GRAMS) * premium;
        theirInr = usdPerGram * cpu * inrPerUnit * 10 * duty;
        local = m.currency === 'INR' ? theirInr / 10 : usdPerGram * cpu;
      } else {
        const usdPerKg = (prices.spotSilver / TROY_OZ_TO_GRAMS) * 1000 * premium;
        theirInr = usdPerKg * cpu * inrPerUnit * duty;
        local = m.currency === 'INR' ? theirInr : usdPerKg * cpu;
      }
      const diffAmt = theirInr - base;
      rows.push({ ...m, quoteMetal, theirInr, local, diffAmt, diffPct: base > 0 ? (diffAmt / base) * 100 : 0 });
    }

    rows.sort(sortBy === 'az'
      ? (a, b) => a.name.localeCompare(b.name)
      : (a, b) => Math.abs(a.diffPct) - Math.abs(b.diffPct) || a.name.localeCompare(b.name));

    rows.unshift({
      id: 'x-sj', name: 'Satyanarayan Jewellers', city: 'Cuttack', state: 'Odisha', country: 'India',
      currency: 'INR', metal, quoteMetal: metal, basisPct: 0, isShop: true,
      theirInr: shopBase,
      local: metal === 'gold' ? shopBase / 10 : shopBase,
      diffAmt: 0, diffPct: 0
    });
    return rows;
  }

  function unitToGrams(weight, unit) {
    const w = Math.max(0, Number(weight) || 0);
    if (unit === '10g') return w * 10;
    if (unit === 'tola' || unit === 'bhori') return w * TOLA_TO_GRAMS;
    if (unit === 'kg') return w * 1000;
    if (unit === 'oz') return w * TROY_OZ_TO_GRAMS;
    return w;
  }

  function computeQuoteMath({ metal, weight, unit, makingVal, makingType, includeGst }, prices = state.prices, overrideStatutory = null) {
    if (!prices) return null;
    const perGramMap = {
      '24K': prices.gold999ExGstGram,
      '995': prices.gold995ExGstGram,
      '22K': prices.gold916ExGstGram,
      '18K': prices.gold18ExGstGram,
      S999: prices.silver999ExGstGram,
      S925: prices.silver925ExGstGram
    };
    const isSilver = metal === 'S999' || metal === 'S925';
    const grams = unitToGrams(weight, unit);
    const perGram = perGramMap[metal] || prices.gold916ExGstGram;
    const baseRaw = grams * perGram;
    const baseValue = Math.round(baseRaw);
    const mv = Math.max(0, Number(makingVal) || 0);
    let makingRaw = 0;
    let makingLabel = `${mv}%`;
    if (makingType === 'per_g') {
      makingRaw = grams * mv;
      makingLabel = `${fmtINR(mv, 0)}/g`;
    } else if (makingType === 'flat') {
      makingRaw = mv;
      makingLabel = `${fmtINR(mv, 0)} flat`;
    } else {
      makingRaw = baseRaw * (mv / 100);
      makingLabel = `${mv}%`;
    }
    const makingCharges = Math.round(makingRaw);
    const gstPct = statutoryRatesFor(isSilver ? 'silver' : 'gold', overrideStatutory).gstPct;
    const gstAmount = includeGst ? Math.round((baseRaw + makingRaw) * (gstPct / 100)) : 0;
    const grandTotal = baseValue + makingCharges + gstAmount;
    return { grams, baseValue, makingCharges, makingLabel, gstPct, gstAmount, grandTotal };
  }

  function computeOldExchangeMath({ metal, purity, weight, stone, hallmarked, newBill }, prices = state.prices) {
    if (!prices) return null;
    const grossGrams = Math.max(0, Number(weight) || 0);
    const stoneGrams = Math.min(grossGrams, Math.max(0, Number(stone) || 0));
    const netGrams = Math.max(0, grossGrams - stoneGrams);
    const pur = Math.min(100, Math.max(0, Number(purity) || 0));
    const finePerGram = metal === 'silver' ? prices.silver999ExGstGram : prices.gold999ExGstGram;
    const grossValue = netGrams * finePerGram * (pur / 99.9);
    const deductPct = hallmarked ? 0 : 30;
    const deductAmount = grossValue * (deductPct / 100);
    const netValue = grossValue - deductAmount;
    const bill = Number(newBill);
    const hasBill = Number.isFinite(bill) && bill > 0;
    return {
      netGrams,
      grossValue,
      deductPct,
      deductAmount,
      netValue,
      hasBill,
      balance: hasBill ? bill - netValue : 0
    };
  }

  function buildRatesShareText(prices = state.prices, cityId = state.cityId, overrideStatutory = null) {
    if (!prices) return '';
    const city = CITIES[cityId] || CITIES.cuttack;
    const gGst = statutoryRatesFor('gold', overrideStatutory).gstPct;
    const sGst = statutoryRatesFor('silver', overrideStatutory).gstPct;
    const stamp = state.live.lastSync ? fmtTime(state.live.lastSync) : fmtTime(new Date());
    return [
      `Satyanarayan Jewellers — ${city.name}, ${city.state}`,
      `Live Bullion Rates (${stamp} IST · ${statutoryLabel('gold', overrideStatutory)})`,
      '',
      `Gold (per 10g, ex-GST / incl. ${gGst}% GST):`,
      `• 999 (24K): ${fmtINR(prices.gold999ExGst)} / ${fmtINR(prices.gold999)}`,
      `• 995 Fine: ${fmtINR(prices.gold995ExGst)} / ${fmtINR(prices.gold995)}`,
      `• 916 (22K): ${fmtINR(prices.gold916ExGst)} / ${fmtINR(prices.gold916)}`,
      `• 750 (18K): ${fmtINR(prices.gold18ExGst)} / ${fmtINR(prices.gold18)}`,
      '',
      `Silver (per kg, ex-GST / incl. ${sGst}% GST):`,
      `• 999 Fine: ${fmtINR(prices.silver999ExGst)} / ${fmtINR(prices.silver999)}`,
      `• 925 Sterling: ${fmtINR(prices.silver925ExGst)} / ${fmtINR(prices.silver925)}`,
      `• MCX estimate: ${fmtINR(prices.silverMCX)} / ${fmtINR(prices.silverMCXGst)}`,
      '',
      `Spot: XAU ${fmtUSD(prices.spotGold)}/oz · XAG ${fmtUSD(prices.spotSilver)}/oz · USD/INR ₹${Number(prices.usdInr).toFixed(2)}`,
      `GSTIN: ${SHOP_GSTIN} · Indicative estimates, making charges extra.`
    ].join('\n');
  }

  function median(vals) {
    const s = vals.slice().sort((a, b) => a - b);
    if (!s.length) return null;
    const mid = Math.floor(s.length / 2);
    return s.length % 2 ? s[mid] : (s[mid - 1] + s[mid]) / 2;
  }

  // =========================================================================
  // ADMIN SUITE PURE HELPERS: AUTO-PRICING, BILL SLIPS, ORDERS & QR SVG
  // =========================================================================
  function inferMetalCode(category = 'Gold', purity = '') {
    const cat = String(category || '').toLowerCase();
    const pur = String(purity || '').toUpperCase();
    if (cat === 'silver' || pur.includes('SILVER') || pur.includes('925') || pur.includes('S999') || pur.includes('S925')) {
      return pur.includes('925') ? 'S925' : 'S999';
    }
    if (pur.includes('24K') || pur.includes('999')) return '24K';
    if (pur.includes('995')) return '995';
    if (pur.includes('18K') || pur.includes('750')) return '18K';
    return '22K';
  }

  function normalizeStockStatus(val) {
    return val === 'made_to_order' || val === 'sold_out' ? val : 'in_stock';
  }

  function stockStatusLabel(val) {
    const norm = normalizeStockStatus(val);
    if (norm === 'made_to_order') return 'Made to Order';
    if (norm === 'sold_out') return 'Sold Out';
    return 'In Stock';
  }

  // A product's making charges are charged one of two ways at the counter: as a percentage
  // of the metal value (`pct`, the original catalogue shape) or as a flat ₹ per gram
  // (`per_g`). Catalogue records written before per-gram support carry only `makingPct`,
  // so a missing/unknown `makingType` always resolves to `pct` — old pieces reprice and
  // bill exactly as they did before. The inactive field is stored as 0 so every published
  // record carries the full { makingType, makingPct, makingPerGram } shape.
  function normalizeMakingType(val) {
    return val === 'per_g' ? 'per_g' : 'pct';
  }

  function normalizeMakingPerGram(val) {
    const n = Number(val);
    return Number.isFinite(n) && n > 0 ? n : 0;
  }

  function resolveItemMaking(item = {}) {
    const makingType = normalizeMakingType(item && item.makingType);
    const makingPct = Math.max(0, Math.min(100, Number(item && item.makingPct) || 0));
    const makingPerGram = normalizeMakingPerGram(item && item.makingPerGram);
    return makingType === 'per_g'
      ? { makingType, makingPct: 0, makingPerGram }
      : { makingType, makingPct, makingPerGram: 0 };
  }

  function itemMakingValue(item = {}) {
    const m = resolveItemMaking(item);
    return m.makingType === 'per_g' ? m.makingPerGram : m.makingPct;
  }

  function itemMakingLabel(item = {}) {
    const m = resolveItemMaking(item);
    return m.makingType === 'per_g' ? `${fmtINR(m.makingPerGram)}/g` : `${m.makingPct}%`;
  }

  function computeAutoItemPrice({ category = 'Gold', purity = '', weight = 0, makingPct = 10, makingType, makingPerGram, includeGst = true }, prices = state.prices, overrideStatutory = null) {
    const w = Math.max(0, Number(weight) || 0);
    if (!prices || !(w > 0)) return null;
    const metal = inferMetalCode(category, purity);
    const mt = normalizeMakingType(makingType);
    // Per-gram callers that pass only the single form value as `makingPct` (the upload/edit
    // inputs carry one number whose meaning follows the type selector) still price per gram.
    const makingVal = mt === 'per_g'
      ? (makingPerGram !== undefined && makingPerGram !== null && makingPerGram !== ''
        ? Math.max(0, Number(makingPerGram) || 0)
        : Math.max(0, Number(makingPct) || 0))
      : Math.max(0, Number(makingPct) || 0);
    const quote = computeQuoteMath({
      metal,
      weight: w,
      unit: 'g',
      makingVal,
      makingType: mt,
      includeGst: includeGst !== false
    }, prices, overrideStatutory);
    // `exGstTotal` is what this piece costs without the 3% GST — i.e. the rate the Customer PWA's
    // Jewellery Calculator shows for the same metal/weight/making — so the two apps can be compared
    // line for line instead of one showing a +GST total and the other an ex-GST one.
    const exGstTotal = quote ? quote.baseValue + quote.makingCharges : null;
    return quote ? { ...quote, metal, exGstTotal, makingType: mt, makingVal } : null;
  }

  function computeBillTotals(billDraft = {}, prices = state.prices, overrideStatutory = null) {
    const rawLines = Array.isArray(billDraft.lines) ? billDraft.lines : [];
    const includeGst = billDraft.includeGst !== false;
    const computedLines = rawLines.map((ln, idx) => {
      const metal = ['24K', '995', '22K', '18K', 'S999', 'S925'].includes(ln.metal) ? ln.metal : '22K';
      const isSilver = metal === 'S999' || metal === 'S925';
      const weight = Math.max(0, Number(ln.weight) || 0);
      const perGramMap = prices ? {
        '24K': prices.gold999ExGstGram,
        '995': prices.gold995ExGstGram,
        '22K': prices.gold916ExGstGram,
        '18K': prices.gold18ExGstGram,
        S999: prices.silver999ExGstGram,
        S925: prices.silver925ExGstGram
      } : {};
      const customRate = Number(ln.ratePerGram);
      const ratePerGram = Number.isFinite(customRate) && customRate > 0
        ? customRate
        : (Number(perGramMap[metal]) || 0);
      const metalValue = Math.round(weight * ratePerGram);
      const mv = Math.max(0, Number(ln.makingVal) || 0);
      const mt = ln.makingType === 'per_g' || ln.makingType === 'flat' ? ln.makingType : 'pct';
      let makingCharges = 0;
      let makingLabel = `${mv}%`;
      if (mt === 'per_g') {
        makingCharges = Math.round(weight * mv);
        makingLabel = `${fmtINR(mv)}/g`;
      } else if (mt === 'flat') {
        makingCharges = Math.round(mv);
        makingLabel = `${fmtINR(mv)} flat`;
      } else {
        makingCharges = Math.round(metalValue * (mv / 100));
      }
      const gstPct = statutoryRatesFor(isSilver ? 'silver' : 'gold', overrideStatutory).gstPct;
      const taxable = metalValue + makingCharges;
      const gstAmount = includeGst ? Math.round(taxable * (gstPct / 100)) : 0;
      return {
        id: ln.id || `line-${idx + 1}`,
        desc: String(ln.desc || 'Jewellery Item').trim().slice(0, 80),
        metal,
        huid: String(ln.huid || '').trim().toUpperCase().slice(0, 12),
        weight,
        ratePerGram,
        metalValue,
        makingVal: mv,
        makingType: mt,
        makingLabel,
        makingCharges,
        taxable,
        gstPct,
        gstAmount,
        lineTotal: taxable + gstAmount
      };
    });

    const totalWeight = computedLines.reduce((acc, l) => acc + l.weight, 0);
    const metalSubtotal = computedLines.reduce((acc, l) => acc + l.metalValue, 0);
    const makingSubtotal = computedLines.reduce((acc, l) => acc + l.makingCharges, 0);
    const discount = Math.min(metalSubtotal + makingSubtotal, Math.max(0, Math.round(Number(billDraft.discount) || 0)));
    const taxableValue = Math.max(0, metalSubtotal + makingSubtotal - discount);
    const rawGstTotal = computedLines.reduce((acc, l) => acc + l.gstAmount, 0);
    const preDiscountTaxable = metalSubtotal + makingSubtotal;
    const discountRatio = preDiscountTaxable > 0 ? (taxableValue / preDiscountTaxable) : 0;
    const gstTotal = includeGst
      ? (discount > 0
        ? Math.round(computedLines.reduce((acc, l) => acc + l.taxable * (l.gstPct / 100), 0) * discountRatio)
        : rawGstTotal)
      : 0;
    const cgst = Math.floor(gstTotal / 2);
    const sgst = gstTotal - cgst;
    const grossTotal = taxableValue + gstTotal;
    const oldExchange = Math.max(0, Math.round(Number(billDraft.oldExchange) || 0));
    const advance = Math.max(0, Math.round(Number(billDraft.advance) || 0));
    const netPayable = grossTotal - oldExchange - advance;

    return {
      lines: computedLines,
      totalWeight,
      metalSubtotal,
      makingSubtotal,
      discount,
      taxableValue,
      gstTotal,
      cgst,
      sgst,
      grossTotal,
      oldExchange,
      advance,
      netPayable
    };
  }

  function buildBillShareText(billDraft = {}, totals = null) {
    const t = totals || computeBillTotals(billDraft);
    const docType = String(billDraft.docType || 'GST Estimate').trim();
    const billNo = String(billDraft.billNo || 'SJ-EST').trim();
    const cust = String(billDraft.customerName || 'Walk-in Customer').trim();
    const dateStr = todayIstIso();
    const out = [
      `*SATYANARAYAN JEWELLERS* — Cuttack, Odisha`,
      `GSTIN: ${SHOP_GSTIN} · BIS Hallmarked Showroom`,
      `${docType} #${billNo} · Date: ${dateStr}`,
      `Customer: ${cust}${billDraft.customerPhone ? ` (${billDraft.customerPhone})` : ''}`,
      '--------------------------------'
    ];
    if (!t.lines.length) {
      out.push('(No jewellery items added yet)');
    } else {
      t.lines.forEach((ln, idx) => {
        const huidStr = ln.huid ? ` · HUID:${ln.huid}` : '';
        out.push(`${idx + 1}. ${ln.desc} [${ln.metal} · ${ln.weight.toFixed(3)}g${huidStr}]`);
        out.push(`   Metal ${fmtINR(ln.metalValue)} + Making (${ln.makingLabel}) ${fmtINR(ln.makingCharges)} = ${fmtINR(ln.taxable)}`);
      });
    }
    out.push('--------------------------------');
    if (t.discount > 0) {
      out.push(`Metal + Making Subtotal: ${fmtINR(t.metalSubtotal + t.makingSubtotal)}`);
      out.push(`Less Special Discount: -${fmtINR(t.discount)}`);
    }
    out.push(`Taxable Subtotal: ${fmtINR(t.taxableValue)}`);
    if (t.gstTotal > 0) out.push(`GST (CGST ${fmtINR(t.cgst)} + SGST ${fmtINR(t.sgst)}): +${fmtINR(t.gstTotal)}`);
    out.push(`Gross Bill Value: ${fmtINR(t.grossTotal)}`);
    if (t.oldExchange > 0) out.push(`Less Old Metal Exchange: -${fmtINR(t.oldExchange)}`);
    if (t.advance > 0) out.push(`Less Advance Received: -${fmtINR(t.advance)}`);
    out.push(t.netPayable >= 0 ? `*Net Balance Payable: ${fmtINR(t.netPayable)}*` : `*Net Refund Due: ${fmtINR(Math.abs(t.netPayable))}*`);
    if (billDraft.notes) out.push(`Note: ${String(billDraft.notes).trim()}`);
    return out.join('\n');
  }

  function sanitizeOrderRecord(raw = {}) {
    const name = String(raw.customerName || raw.name || '').trim().slice(0, 80);
    const item = String(raw.item || '').trim().slice(0, 120);
    if (!name || !item) return null;
    const statusAllowed = ['Booked', 'Karigar', 'Ready', 'Delivered'];
    const status = statusAllowed.includes(raw.status) ? raw.status : 'Booked';
    return {
      id: String(raw.id || `ord-${Date.now()}-${Math.random().toString(36).slice(2, 6)}`).replace(/[^a-zA-Z0-9_-]/g, ''),
      customerName: name,
      phone: String(raw.phone || '').replace(/[^\d+]/g, '').slice(0, 15),
      item,
      metal: ['24K', '22K', '18K', 'S999', 'S925'].includes(raw.metal) ? raw.metal : '22K',
      weight: Math.max(0, Number(raw.weight) || 0),
      lockedRate: Math.max(0, Number(raw.lockedRate) || 0),
      advance: Math.max(0, Math.round(Number(raw.advance) || 0)),
      dueDate: /^\d{4}-\d{2}-\d{2}$/.test(String(raw.dueDate || '')) ? String(raw.dueDate) : '',
      status,
      note: String(raw.note || '').trim().slice(0, 180),
      createdAt: raw.createdAt || new Date().toISOString()
    };
  }

  function buildOrderWhatsAppText(order) {
    if (!order) return '';
    const statusLine = order.status === 'Ready'
      ? 'Your custom jewellery order is *READY FOR PICKUP* at our Cuttack showroom.'
      : order.status === 'Delivered'
        ? 'Thank you for collecting your jewellery order from Satyanarayan Jewellers!'
        : `Order status update: *${order.status}*.`;
    const parts = [
      `Namaskar ${order.customerName},`,
      `Greetings from *Satyanarayan Jewellers (Cuttack)*!`,
      statusLine,
      '',
      `• Order Ref: ${order.id}`,
      `• Item: ${order.item} (${order.metal}${order.weight > 0 ? ` · ~${Number(order.weight).toFixed(2)}g` : ''})`,
      order.lockedRate > 0 ? `• Rate Locked: ${fmtINR(order.lockedRate)}/g` : '',
      order.advance > 0 ? `• Advance Received: ${fmtINR(order.advance)}` : '',
      order.dueDate ? `• Promised Date: ${order.dueDate}` : '',
      order.note ? `• Note: ${order.note}` : '',
      '',
      `GSTIN: ${SHOP_GSTIN} · Please visit or reply for any assistance.`
    ].filter(Boolean);
    return parts.join('\n');
  }

  function catalogItemsToCsv(items = []) {
    const cols = ['id', 'name', 'category', 'purity', 'weight_g', 'making_pct', 'making_type', 'making_per_gram_inr', 'price_inr', 'stock_status', 'stock_qty', 'featured', 'sku', 'note', 'created_at'];
    const escCsv = (val) => {
      let s = String(val == null ? '' : val).replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/g, '').replace(/[\r\n]+/g, ' ');
      if (/^[\s\t]*[=+\-@|]/.test(s) || /^\t/.test(s)) s = `'${s}`;
      if (/[",]/.test(s)) return `"${s.replace(/"/g, '""')}"`;
      return s;
    };
    const rows = items.map((p) => [
      p.id || '',
      p.name || '',
      p.category || 'Gold',
      p.purity || '',
      Number(p.weight) || 0,
      resolveItemMaking(p).makingPct,
      resolveItemMaking(p).makingType,
      resolveItemMaking(p).makingPerGram,
      Number(p.price) || 0,
      normalizeStockStatus(p.stockStatus),
      normalizeStockQty(p.stockQty),
      p.featured ? 'yes' : 'no',
      p.sku || '',
      p.note || '',
      p.createdAt || ''
    ].map(escCsv).join(','));
    return [cols.join(','), ...rows].join('\n');
  }

  // =========================================================================
  // SHOP PROFILE, INVENTORY HEALTH, AUDIT LOG, BACKUP RESTORE & DIAGNOSTICS
  // =========================================================================
  const SJ_SHOP = (typeof window !== 'undefined' && window.SJShop) || (typeof globalThis !== 'undefined' ? globalThis.SJShop : null) || null;
  const SHOP_PROFILE = SJ_SHOP ? SJ_SHOP.profile : null;
  const LOW_STOCK_THRESHOLD = 2;
  const ADMIN_AUDIT_KEY = 'satyanarayan_admin_audit_v1';
  const ADMIN_BACKUP_META_KEY = 'satyanarayan_admin_backup_meta_v1';
  const CLIENT_ERRORS_KEY = 'satyanarayan_client_errors_v1';
  const CLIENT_USAGE_KEY = 'satyanarayan_usage_v1';
  const PROFILE_FIELD_LABELS = {
    whatsapp: 'WhatsApp enquiry number',
    phone: 'Showroom phone',
    email: 'Enquiry email',
    street: 'Street address',
    postalCode: 'PIN code',
    geo: 'Map coordinates'
  };

  // Enquiries go to the showroom number when shop-config.js has one, otherwise WhatsApp
  // opens its own contact picker so the message is never lost.
  function whatsappShareHref(text) {
    const number = SJ_SHOP ? SJ_SHOP.whatsappNumber() : '';
    return `https://wa.me/${number}?text=${encodeURIComponent(text)}`;
  }

  // 0 pieces means "not tracked yet"; only tracked, nearly empty stock raises an alert.
  function normalizeStockQty(value) {
    const n = Number(value);
    if (!Number.isFinite(n) || n <= 0) return 0;
    return Math.min(99999, Math.floor(n));
  }

  function isLowStockItem(item) {
    if (!item || typeof item !== 'object') return false;
    if (normalizeStockStatus(item.stockStatus) !== 'in_stock') return false;
    const qty = normalizeStockQty(item.stockQty);
    return qty >= 1 && qty <= LOW_STOCK_THRESHOLD;
  }

  function computeInventoryHealth(items = []) {
    const health = { total: 0, inStock: 0, lowStock: 0, madeToOrder: 0, soldOut: 0, unitsInStock: 0, lowStockItems: [] };
    (Array.isArray(items) ? items : []).forEach((item) => {
      if (!item || typeof item !== 'object' || !item.name) return;
      health.total += 1;
      const stock = normalizeStockStatus(item.stockStatus);
      if (stock === 'sold_out') { health.soldOut += 1; return; }
      if (stock === 'made_to_order') { health.madeToOrder += 1; return; }
      health.inStock += 1;
      const qty = normalizeStockQty(item.stockQty);
      health.unitsInStock += qty;
      if (isLowStockItem(item)) {
        health.lowStock += 1;
        health.lowStockItems.push({ id: String(item.id || ''), name: String(item.name), sku: String(item.sku || ''), stockQty: qty });
      }
    });
    health.lowStockItems.sort((a, b) => a.stockQty - b.stockQty || a.name.localeCompare(b.name, 'en'));
    return health;
  }

  // --- Audit log (device-local trail of every inventory/billing action) ---
  function sanitizeAuditEntry(raw) {
    if (!raw || typeof raw !== 'object') return null;
    const action = String(raw.action || '').trim().slice(0, 60);
    if (!action) return null;
    const at = typeof raw.at === 'string' && !Number.isNaN(Date.parse(raw.at)) ? new Date(raw.at).toISOString() : new Date().toISOString();
    return {
      at,
      action,
      detail: String(raw.detail || '').replace(/\s+/g, ' ').trim().slice(0, 220),
      by: String(raw.by || '').trim().slice(0, 60)
    };
  }

  function readAuditLog() {
    try {
      const parsed = JSON.parse(lsGet(ADMIN_AUDIT_KEY, '[]'));
      return Array.isArray(parsed) ? parsed.map(sanitizeAuditEntry).filter(Boolean).slice(0, 200) : [];
    } catch { return []; }
  }

  function auditEntriesToCsv(entries = []) {
    const escCsv = (val) => {
      let s = String(val == null ? '' : val).replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/g, '').replace(/[\r\n]+/g, ' ');
      if (/^[\s\t]*[=+\-@|]/.test(s) || /^\t/.test(s)) s = `'${s}`;
      if (/[",]/.test(s)) return `"${s.replace(/"/g, '""')}"`;
      return s;
    };
    const rows = (Array.isArray(entries) ? entries : []).map((entry) => [entry.at, entry.action, entry.detail, entry.by].map(escCsv).join(','));
    return ['timestamp,action,detail,by', ...rows].join('\n');
  }

  function logAudit(action, detail = '') {
    const entry = sanitizeAuditEntry({ at: new Date().toISOString(), action, detail, by: (state.admin && state.admin.login) || 'local device' });
    if (!entry) return;
    const next = [entry, ...readAuditLog()].slice(0, 200);
    lsSet(ADMIN_AUDIT_KEY, JSON.stringify(next));
    renderAuditLog();
  }

  function renderAuditLog() {
    const host = $('audit-log-list');
    if (!host) return;
    const entries = readAuditLog();
    if (!entries.length) {
      host.innerHTML = 'No admin actions recorded on this device yet.';
      return;
    }
    host.innerHTML = entries.slice(0, 40).map((entry) => {
      const when = new Date(entry.at);
      const stamp = Number.isNaN(when.getTime()) ? entry.at : when.toLocaleString('en-IN', { dateStyle: 'medium', timeStyle: 'short' });
      return `<p style="margin:0 0 0.3rem;"><strong>${escapeHtml(entry.action)}</strong> <span class="mono" style="color:var(--text-dim);">· ${escapeHtml(stamp)}${entry.by ? ` · ${escapeHtml(entry.by)}` : ''}</span>${entry.detail ? `<br><span style="color:var(--text-2);">${escapeHtml(entry.detail)}</span>` : ''}</p>`;
    }).join('');
  }

  // --- Backup validation & restore (orders + local drafts only) ---
  function sanitizeBackupDraft(raw) {
    if (!raw || typeof raw !== 'object') return null;
    const name = String(raw.name || '').trim().slice(0, 80);
    if (!name) return null;
    const price = Number(raw.price);
    const id = String(raw.id || `prod-restored-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`).replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 64);
    return {
      id: id || `prod-restored-${Date.now()}`,
      name,
      category: ['Gold', 'Silver', 'Other'].includes(raw.category) ? raw.category : 'Gold',
      purity: String(raw.purity || '').slice(0, 20),
      weight: Math.max(0, Number(raw.weight) || 0),
      ...resolveItemMaking(raw),
      price: Number.isFinite(price) && price > 0 ? price : 0,
      priceBasis: raw.priceBasis === 'metal' ? 'metal' : 'metal_making_gst',
      sku: String(raw.sku || '').slice(0, 40),
      stockStatus: normalizeStockStatus(raw.stockStatus),
      stockQty: normalizeStockQty(raw.stockQty),
      featured: Boolean(raw.featured),
      note: String(raw.note || '').slice(0, 160),
      media: [],
      createdAt: typeof raw.createdAt === 'string' && !Number.isNaN(Date.parse(raw.createdAt)) ? raw.createdAt : new Date().toISOString(),
      restored: true
    };
  }

  function validateBackupPayload(raw) {
    let data = raw;
    if (typeof raw === 'string') {
      try {
        data = JSON.parse(raw);
      } catch {
        return { ok: false, errors: ['Backup file is not valid JSON.'], orders: [], drafts: [], exportedAt: '' };
      }
    }
    if (!data || typeof data !== 'object' || Array.isArray(data)) {
      return { ok: false, errors: ['Backup must be a JSON object exported from SJ Admin.'], orders: [], drafts: [], exportedAt: '' };
    }
    const errors = [];
    if (data.gstin && String(data.gstin) !== SHOP_GSTIN) {
      return {
        ok: false,
        fatal: true,
        errors: [`Backup GSTIN ${String(data.gstin).slice(0, 20)} does not match this showroom (${SHOP_GSTIN}).`],
        orders: [],
        drafts: [],
        exportedAt: ''
      };
    }
    if (!Array.isArray(data.orders) && !Array.isArray(data.drafts)) {
      errors.push('Backup has neither an "orders" nor a "drafts" array.');
    }
    const rawOrders = Array.isArray(data.orders) ? data.orders : [];
    const rawDrafts = Array.isArray(data.drafts) ? data.drafts : [];
    const orders = rawOrders.map(sanitizeOrderRecord).filter(Boolean);
    const drafts = rawDrafts.map(sanitizeBackupDraft).filter(Boolean);
    const skippedOrders = rawOrders.length - orders.length;
    const skippedDrafts = rawDrafts.length - drafts.length;
    if (skippedOrders > 0) errors.push(`${skippedOrders} order record${skippedOrders === 1 ? '' : 's'} could not be read and will be skipped.`);
    if (skippedDrafts > 0) errors.push(`${skippedDrafts} draft record${skippedDrafts === 1 ? '' : 's'} could not be read and will be skipped.`);
    return { ok: errors.length === 0, errors, orders, drafts, exportedAt: typeof data.exportedAt === 'string' ? data.exportedAt : '' };
  }

  async function applyBackupImport(result) {
    let restoredOrders = 0;
    let restoredDrafts = 0;
    if (result.orders.length) {
      const byId = new Map(state.orders.items.map((order) => [order.id, order]));
      result.orders.forEach((order) => { byId.set(order.id, order); restoredOrders += 1; });
      state.orders.items = Array.from(byId.values()).sort((a, b) => (Date.parse(b.createdAt || '') || 0) - (Date.parse(a.createdAt || '') || 0));
      persistOrderBook();
      renderOrderBook();
    }
    const existingDrafts = new Set(state.admin.localItems.map((draft) => draft.id));
    for (const draft of result.drafts) {
      if (existingDrafts.has(draft.id)) continue;
      try {
        await saveLocalDraft(draft);
        state.admin.localItems.unshift(draft);
        existingDrafts.add(draft.id);
        restoredDrafts += 1;
      } catch { /* IndexedDB unavailable: the order restore still stands */ }
    }
    if (restoredDrafts) renderCatalog();
    let prevMeta = {};
    try { prevMeta = JSON.parse(lsGet(ADMIN_BACKUP_META_KEY, '{}')) || {}; } catch { prevMeta = {}; }
    lsSet(ADMIN_BACKUP_META_KEY, JSON.stringify({
      ...prevMeta,
      importedAt: new Date().toISOString(),
      orders: restoredOrders,
      drafts: restoredDrafts,
      sourceExportedAt: result.exportedAt || ''
    }));
    logAudit('Backup restored', `${restoredOrders} order(s) and ${restoredDrafts} draft(s) imported`);
    renderBackupCard();
    return { orders: restoredOrders, drafts: restoredDrafts };
  }

  // --- Printable inventory sheet & low-stock export ---
  function buildInventoryPrintHtml(items = []) {
    const rows = (Array.isArray(items) ? items : []).map((item) => {
      const stock = normalizeStockStatus(item.stockStatus);
      const label = stock === 'sold_out' ? 'Sold Out' : stock === 'made_to_order' ? 'Made to Order' : 'In Stock';
      return `<tr>
        <td>${escapeHtml(item.name || '')}</td>
        <td>${escapeHtml(item.sku || item.id || '')}</td>
        <td>${escapeHtml(item.purity || '')}</td>
        <td style="text-align:right;">${Number(item.weight) || 0}</td>
        <td style="text-align:center;">${escapeHtml(label)}</td>
        <td style="text-align:center;">${normalizeStockQty(item.stockQty)}</td>
        <td style="text-align:right;">${fmtINR(Number(item.price) || 0)}</td>
      </tr>`;
    }).join('');
    const stamp = todayIstIso();
    return `<div class="bill-preview-paper" style="max-width:52rem;margin:0 auto;">
      <h1 style="font-size:1rem;margin:0 0 0.2rem;">Satyanarayan Jewellers — Inventory Sheet</h1>
      <p style="margin:0 0 0.5rem;font-size:0.68rem;color:#5C4722;">Cuttack, Odisha · GSTIN ${SHOP_GSTIN} · Printed ${escapeHtml(stamp)} · ${(items || []).length} item(s)</p>
      <table>
        <thead><tr><th>Item</th><th>Code</th><th>Purity</th><th>Weight (g)</th><th>Stock</th><th>Pieces</th><th>Price</th></tr></thead>
        <tbody>${rows || '<tr><td colspan="7">No inventory items.</td></tr>'}</tbody>
      </table>
      <p style="margin:0.5rem 0 0;font-size:0.64rem;color:#5C4722;">Device-generated sheet for counter use. Prices follow the last published basis; confirm against the live board before quoting.</p>
    </div>`;
  }

  function lowStockItems(items = []) {
    return (Array.isArray(items) ? items : []).filter((item) => isLowStockItem(item));
  }

  // --- Renderers for the catalogue health strip and the Tools & Rules cards ---
  function inventoryPool() {
    return [
      ...state.admin.localItems.map((item) => ({ ...item, _source: 'local' })),
      ...state.admin.publishedItems.map((item) => ({ ...item, _source: 'published' }))
    ];
  }

  function renderInventoryHealth() {
    const items = inventoryPool();
    const health = computeInventoryHealth(items);
    const set = (id, value) => { const el = $(id); if (el) el.textContent = String(value); };
    set('inv-kpi-instock', health.inStock);
    set('inv-kpi-low', health.lowStock);
    set('inv-kpi-mto', health.madeToOrder);
    set('inv-kpi-out', health.soldOut);
    const sub = $('inventory-health-sub');
    if (sub) {
      sub.textContent = health.total
        ? `${health.total} item(s) · ${health.unitsInStock} tracked piece(s) on hand · low-stock alerts fire at ${LOW_STOCK_THRESHOLD} pieces or fewer.`
        : 'No items yet — publish a piece to start tracking stock.';
    }
    const host = $('inventory-lowstock-list');
    if (!host) return;
    if (!health.lowStockItems.length) {
      host.innerHTML = '<p style="margin:0;"><strong>No low-stock alerts.</strong> Tracked items are above the alert threshold.</p>';
      return;
    }
    host.innerHTML = `<p style="margin:0 0 0.35rem;"><strong>Low stock (${health.lowStockItems.length}):</strong></p><ul class="pwa-steps" style="margin:0;">${health.lowStockItems.map((item) => `<li>${escapeHtml(item.name)}${item.sku ? ` · <span class="mono">${escapeHtml(item.sku)}</span>` : ''} — ${item.stockQty} left</li>`).join('')}</ul>`;
  }

  function renderShopProfileCard() {
    const status = $('shop-profile-status');
    const hours = $('shop-profile-hours');
    const list = $('shop-profile-missing');
    if (!SJ_SHOP) {
      if (status) status.textContent = 'shop-config.js did not load — contact details are unavailable.';
      if (list) list.innerHTML = '';
      return;
    }
    const missing = SJ_SHOP.missingFields();
    if (status) {
      status.textContent = missing.length
        ? `${missing.length} field(s) still to fill in shop-config.js`
        : 'All contact fields published';
    }
    if (hours) {
      const stateNow = SJ_SHOP.openState();
      const today = SJ_SHOP.hoursFor(SJ_SHOP.istNow().day);
      const todayText = today ? `${today.open}–${today.close}` : 'closed today';
      const reason = stateNow.reason === 'holiday' ? 'Closed today (holiday)' : `${stateNow.open ? 'Open now' : 'Closed now'} · ${todayText} IST`;
      hours.textContent = reason;
    }
    const addressEl = $('shop-profile-address');
    if (addressEl) {
      // Same helper the customer showroom strip uses, so the desk previews exactly what ships.
      addressEl.textContent = SJ_SHOP.addressLines().join(', ');
    }
    if (list) {
      list.innerHTML = missing.length
        ? missing.map((field) => `<li>${escapeHtml(PROFILE_FIELD_LABELS[field] || field)} <span class="mono" style="color:var(--text-dim);">(${escapeHtml(field)})</span></li>`).join('')
        : '<li>Nothing missing. Phone, WhatsApp, email, street address, PIN and map pin are all published.</li>';
    }
  }

  function renderBackupCard() {
    const lastEl = $('backup-last-export');
    const countEl = $('backup-order-count');
    const draftEl = $('backup-draft-count');
    if (countEl) countEl.textContent = String(state.orders.items.length);
    if (draftEl) draftEl.textContent = String(state.admin.localItems.length);
    if (!lastEl) return;
    try {
      const meta = JSON.parse(lsGet(ADMIN_BACKUP_META_KEY, 'null'));
      const impTs = meta && meta.importedAt ? Date.parse(meta.importedAt) : NaN;
      const expTs = meta && meta.exportedAt ? Date.parse(meta.exportedAt) : NaN;
      if (Number.isFinite(expTs) && (!Number.isFinite(impTs) || expTs >= impTs)) {
        lastEl.textContent = `Exported ${new Date(expTs).toLocaleString('en-IN')} (${Number(meta.orders) || 0} orders, ${Number(meta.drafts) || 0} drafts)`;
      } else if (Number.isFinite(impTs)) {
        lastEl.textContent = `Restored ${new Date(impTs).toLocaleString('en-IN')} (${Number(meta.orders) || 0} orders, ${Number(meta.drafts) || 0} drafts)`;
      } else {
        lastEl.textContent = 'Never on this device';
      }
    } catch {
      lastEl.textContent = 'Never on this device';
    }
  }

  function renderClientDiagnosticsCard() {
    const usageEl = $('diag-usage');
    const vitalsEl = $('diag-vitals');
    const fetchEl = $('diag-fetch');
    const errorsEl = $('diag-client-errors');
    let usage = null;
    let errors = [];
    try {
      usage = JSON.parse(lsGet(CLIENT_USAGE_KEY, 'null'));
      const parsedErrors = JSON.parse(lsGet(CLIENT_ERRORS_KEY, '[]'));
      errors = Array.isArray(parsedErrors) ? parsedErrors : [];
    } catch { /* unreadable storage is treated as empty */ }
    if (usageEl) {
      const launches = usage && usage.events ? Number(usage.events.launch) || 0 : 0;
      const days = usage && usage.days ? Object.keys(usage.days).length : 0;
      usageEl.textContent = launches
        ? `${launches} launch(es) across ${days} day(s) · last seen ${usage.lastSeen ? new Date(usage.lastSeen).toLocaleString('en-IN') : 'unknown'}`
        : 'No sessions recorded yet';
    }
    if (vitalsEl) {
      const vitals = (usage && usage.vitals) || {};
      const parts = [];
      if (Number(vitals.lcp) > 0) parts.push(`LCP ${Math.round(Number(vitals.lcp))} ms`);
      if (Number(vitals.cls) > 0) parts.push(`CLS ${Number(vitals.cls).toFixed(3)}`);
      vitalsEl.textContent = parts.length ? parts.join(' · ') : '—';
    }
    if (fetchEl) {
      // Last successful live REST sync, recorded by the customer desk in whole milliseconds.
      const fetchMs = Number((usage && usage.vitals && usage.vitals.fetch) || 0);
      fetchEl.textContent = Number.isFinite(fetchMs) && fetchMs > 0 ? `${Math.round(fetchMs)} ms` : '—';
    }
    if (errorsEl) {
      errorsEl.innerHTML = errors.length
        ? errors.slice(0, 12).map((entry) => {
            const when = entry.at ? new Date(entry.at) : null;
            const stamp = when && !Number.isNaN(when.getTime()) ? when.toLocaleString('en-IN', { dateStyle: 'short', timeStyle: 'short' }) : '';
            return `<p style="margin:0 0 0.3rem;"><strong>${escapeHtml(entry.kind || 'error')}</strong> <span class="mono" style="color:var(--text-dim);">${escapeHtml(stamp)}${entry.view ? ` · ${escapeHtml(entry.view)}` : ''}</span><br><span style="color:var(--text-2);">${escapeHtml(entry.message || '')}</span></p>`;
          }).join('')
        : 'No client errors recorded.';
    }
  }

  function renderAdminInsights() {
    renderInventoryHealth();
    renderShopProfileCard();
    renderBackupCard();
    renderAuditLog();
    renderClientDiagnosticsCard();
  }

  // Self-contained ISO/IEC 18004 QR Code SVG generator (Versions 1-6, ECC Level L, Byte mode).
  // Zero external CDN or network requests — renders crisp scannable vector QR tags offline.
  const QR_GF_EXP = new Uint8Array(512);
  const QR_GF_LOG = new Uint8Array(256);
  (() => {
    let x = 1;
    for (let i = 0; i < 255; i++) {
      QR_GF_EXP[i] = x;
      QR_GF_LOG[x] = i;
      x <<= 1;
      if (x & 0x100) x ^= 0x11d;
    }
    for (let i = 255; i < 512; i++) QR_GF_EXP[i] = QR_GF_EXP[i - 255];
  })();

  function qrReedSolomon(data, ecLen) {
    let gen = [1];
    for (let i = 0; i < ecLen; i++) {
      const next = new Array(gen.length + 1).fill(0);
      const root = QR_GF_EXP[i];
      for (let j = 0; j < gen.length; j++) {
        next[j] ^= gen[j];
        next[j + 1] ^= gen[j] ? QR_GF_EXP[QR_GF_LOG[gen[j]] + QR_GF_LOG[root]] : 0;
      }
      gen = next;
    }
    const rem = new Uint8Array(ecLen);
    for (let i = 0; i < data.length; i++) {
      const factor = data[i] ^ rem[0];
      rem.copyWithin(0, 1);
      rem[ecLen - 1] = 0;
      if (factor) {
        const logF = QR_GF_LOG[factor];
        for (let j = 0; j < ecLen; j++) {
          if (gen[j + 1]) rem[j] ^= QR_GF_EXP[QR_GF_LOG[gen[j + 1]] + logF];
        }
      }
    }
    return rem;
  }

  function generateQrSvg(text, sizePx = 104) {
    const bytes = new TextEncoder().encode(String(text || '').slice(0, 130));
    // Version table (Level L): [version, dataCodewords, ecPerBlock, numBlocks, alignCenters]
    const VERSIONS = [
      [1, 19, 7, 1, []],
      [2, 34, 10, 1, [6, 18]],
      [3, 55, 15, 1, [6, 22]],
      [4, 80, 20, 1, [6, 26]],
      [5, 108, 26, 1, [6, 30]],
      [6, 136, 18, 2, [6, 34]]
    ];
    const spec = VERSIONS.find((v) => bytes.length + 2 <= v[1]) || VERSIONS[VERSIONS.length - 1];
    const [ver, totalDataCw, ecLen, blocks, align] = spec;
    const payload = bytes.slice(0, totalDataCw - 2);
    const bits = [];
    const pushBits = (val, n) => { for (let i = n - 1; i >= 0; i--) bits.push((val >> i) & 1); };
    pushBits(0b0100, 4);
    pushBits(payload.length, 8);
    for (const b of payload) pushBits(b, 8);
    const maxBits = totalDataCw * 8;
    for (let i = 0; i < 4 && bits.length < maxBits; i++) bits.push(0);
    while (bits.length % 8 !== 0) bits.push(0);
    const dataCw = new Uint8Array(totalDataCw);
    for (let i = 0; i < bits.length / 8; i++) {
      let v = 0;
      for (let b = 0; b < 8; b++) v = (v << 1) | bits[i * 8 + b];
      dataCw[i] = v;
    }
    for (let i = bits.length / 8, pad = 0; i < totalDataCw; i++, pad ^= 1) {
      dataCw[i] = pad ? 0x11 : 0xec;
    }

    const blockDataLen = Math.floor(totalDataCw / blocks);
    const dataBlocks = [];
    const ecBlocks = [];
    for (let b = 0; b < blocks; b++) {
      const slice = dataCw.subarray(b * blockDataLen, (b + 1) * blockDataLen);
      dataBlocks.push(slice);
      ecBlocks.push(qrReedSolomon(slice, ecLen));
    }
    const finalCw = [];
    for (let i = 0; i < blockDataLen; i++) for (let b = 0; b < blocks; b++) finalCw.push(dataBlocks[b][i]);
    for (let i = 0; i < ecLen; i++) for (let b = 0; b < blocks; b++) finalCw.push(ecBlocks[b][i]);

    const dim = ver * 4 + 17;
    const grid = Array.from({ length: dim }, () => new Uint8Array(dim));
    const used = Array.from({ length: dim }, () => new Uint8Array(dim));
    const setMod = (r, c, dark) => {
      if (r < 0 || c < 0 || r >= dim || c >= dim) return;
      grid[r][c] = dark ? 1 : 0;
      used[r][c] = 1;
    };
    const placeFinder = (tr, tc) => {
      for (let r = -1; r <= 7; r++) {
        for (let c = -1; c <= 7; c++) {
          const inOuter = r >= 0 && r <= 6 && c >= 0 && c <= 6;
          const onRing = r === 0 || r === 6 || c === 0 || c === 6;
          const inCore = r >= 2 && r <= 4 && c >= 2 && c <= 4;
          setMod(tr + r, tc + c, inOuter && (onRing || inCore));
        }
      }
    };
    placeFinder(0, 0);
    placeFinder(0, dim - 7);
    placeFinder(dim - 7, 0);

    for (let i = 8; i < dim - 8; i++) {
      if (!used[6][i]) setMod(6, i, i % 2 === 0);
      if (!used[i][6]) setMod(i, 6, i % 2 === 0);
    }
    for (const r of align) {
      for (const c of align) {
        if (used[r][c]) continue;
        for (let dr = -2; dr <= 2; dr++) {
          for (let dc = -2; dc <= 2; dc++) {
            setMod(r + dr, c + dc, Math.max(Math.abs(dr), Math.abs(dc)) !== 1);
          }
        }
      }
    }
    // Reserve format areas + dark module
    for (let i = 0; i < 9; i++) {
      if (!used[8][i]) used[8][i] = 1;
      if (!used[i][8]) used[i][8] = 1;
    }
    for (let i = 0; i < 8; i++) {
      used[8][dim - 1 - i] = 1;
      used[dim - 1 - i][8] = 1;
    }
    setMod(dim - 8, 8, true);

    let bitIdx = 0;
    const totalBits = finalCw.length * 8;
    for (let right = dim - 1; right >= 1; right -= 2) {
      if (right === 6) right = 5;
      const upward = ((dim - 1 - right) >> 1) % 2 === 0;
      for (let step = 0; step < dim; step++) {
        const r = upward ? dim - 1 - step : step;
        for (let dc = 0; dc < 2; dc++) {
          const c = right - dc;
          if (used[r][c]) continue;
          const dark = bitIdx < totalBits ? ((finalCw[bitIdx >> 3] >> (7 - (bitIdx & 7))) & 1) : 0;
          bitIdx++;
          grid[r][c] = dark ^ ((r + c) % 2 === 0 ? 1 : 0);
        }
      }
    }
    // Format string for Level L (01) + Mask 0 (000): 0x77c4
    const fmt = 0x77c4;
    const fmtCoordsA = [[8, 0], [8, 1], [8, 2], [8, 3], [8, 4], [8, 5], [8, 7], [8, 8], [7, 8], [5, 8], [4, 8], [3, 8], [2, 8], [1, 8], [0, 8]];
    const fmtCoordsB = [[dim - 1, 8], [dim - 2, 8], [dim - 3, 8], [dim - 4, 8], [dim - 5, 8], [dim - 6, 8], [dim - 7, 8], [8, dim - 8], [8, dim - 7], [8, dim - 6], [8, dim - 5], [8, dim - 4], [8, dim - 3], [8, dim - 2], [8, dim - 1]];
    for (let i = 0; i < 15; i++) {
      const bit = (fmt >> (14 - i)) & 1;
      grid[fmtCoordsA[i][0]][fmtCoordsA[i][1]] = bit;
      grid[fmtCoordsB[i][0]][fmtCoordsB[i][1]] = bit;
    }

    const quiet = 2;
    const vb = dim + quiet * 2;
    let pathD = '';
    for (let r = 0; r < dim; r++) {
      for (let c = 0; c < dim; c++) {
        if (grid[r][c]) pathD += `M${c + quiet},${r + quiet}h1v1h-1z`;
      }
    }
    return `<svg xmlns="http://www.w3.org/2000/svg" width="${Number(sizePx) || 104}" height="${Number(sizePx) || 104}" viewBox="0 0 ${vb} ${vb}" shape-rendering="crispEdges" role="img" aria-label="QR Code"><rect width="${vb}" height="${vb}" fill="#ffffff"/><path d="${pathD}" fill="#111111"/></svg>`;
  }

  // =========================================================================
  // STORAGE, TOKEN HASHING & GITHUB API
  // =========================================================================
  function lsGet(key, fallback = '') {
    try { return localStorage.getItem(key) || fallback; } catch { return fallback; }
  }
  function lsSet(key, val) {
    try { localStorage.setItem(key, val); } catch { /* ignore */ }
  }
  function lsRemove(key) {
    try { localStorage.removeItem(key); } catch { /* ignore */ }
  }

  function getStoredGitHubToken() {
    try {
      // Remove legacy persistent credentials left by older builds; PATs are tab-session only.
      localStorage.removeItem(ADMIN_GH_TOKEN_KEY);
      return sessionStorage.getItem(ADMIN_GH_TOKEN_KEY) || '';
    } catch {
      return '';
    }
  }

  function storeGitHubToken(token) {
    try {
      localStorage.removeItem(ADMIN_GH_TOKEN_KEY);
      sessionStorage.removeItem(ADMIN_GH_TOKEN_KEY);
      if (token) sessionStorage.setItem(ADMIN_GH_TOKEN_KEY, token);
    } catch { /* ignore */ }
  }

  function tokenFingerprint(token) {
    // Non-cryptographic FNV-1a checksum used only to match the last verified token for offline
    // unlock. It is not a security boundary: anyone with device storage access can forge it.
    const s = String(token || '');
    let h = 2166136261;
    for (let i = 0; i < s.length; i++) {
      h ^= s.charCodeAt(i);
      h = Math.imul(h, 16777619);
    }
    return `v1-${(h >>> 0).toString(16)}-${s.length}`;
  }

  function saveVerifiedMeta(token, login) {
    lsSet(ADMIN_VERIFIED_META_KEY, JSON.stringify({
      login,
      fp: tokenFingerprint(token),
      verifiedAt: Date.now()
    }));
  }

  function readVerifiedMeta() {
    try {
      const parsed = JSON.parse(lsGet(ADMIN_VERIFIED_META_KEY, 'null'));
      return parsed && typeof parsed === 'object' ? parsed : null;
    } catch {
      return null;
    }
  }

  async function verifyGitHubToken(token, fetchImpl = fetch) {
    const clean = String(token || '').trim().replace(/^Bearer\s+/i, '').replace(/^["']|["']$/g, '').trim();
    if (!clean) throw new Error('Enter your personal access token.');
    const headers = {
      Authorization: `Bearer ${clean}`,
      Accept: 'application/vnd.github+json',
      'X-GitHub-Api-Version': '2022-11-28'
    };
    let repoRes;
    try {
      repoRes = await fetchImpl(`https://api.github.com/repos/${CATALOG_REPO_ADMIN}/${CATALOG_REPO_NAME}`, { headers, cache: 'no-store' });
    } catch {
      const err = new Error('Could not reach the server. Check your internet connection.');
      err.networkError = true;
      throw err;
    }
    if (repoRes.status === 401) {
      const err = new Error('Token is invalid or expired.');
      err.authError = true;
      throw err;
    }
    if (repoRes.status === 403 || repoRes.status === 404) {
      const err = new Error('Token lacks access to this repository.');
      err.authError = true;
      throw err;
    }
    if (!repoRes.ok) throw new Error(`Token verification failed (HTTP ${repoRes.status}).`);
    const repo = await repoRes.json();
    if (!repo.permissions || repo.permissions.push !== true) {
      const err = new Error('This token is read-only or lacks write access.');
      err.authError = true;
      throw err;
    }
    let login = CATALOG_REPO_ADMIN;
    try {
      const userRes = await fetchImpl('https://api.github.com/user', { headers, cache: 'no-store' });
      if (userRes.ok) {
        const u = await userRes.json();
        if (u && u.login) login = u.login;
      }
    } catch { /* fine-grained token may omit user read */ }
    return { token: clean, login };
  }

  function utf8ToBase64(text) {
    const bytes = new TextEncoder().encode(text);
    let bin = '';
    const chunk = 0x8000;
    for (let i = 0; i < bytes.length; i += chunk) {
      bin += String.fromCharCode.apply(null, bytes.subarray(i, i + chunk));
    }
    return btoa(bin);
  }

  function base64ToUtf8(b64) {
    const bin = atob(String(b64 || '').replace(/\s+/g, ''));
    const bytes = new Uint8Array(bin.length);
    for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
    return new TextDecoder().decode(bytes);
  }

  function blobToBase64(blob) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => {
        const str = String(reader.result || '');
        const idx = str.indexOf(',');
        resolve(idx >= 0 ? str.slice(idx + 1) : str);
      };
      reader.onerror = () => reject(reader.error || new Error('Failed to read media file'));
      reader.readAsDataURL(blob);
    });
  }

  async function ghContentsRequest(method, repoPath, body = null) {
    if (!state.admin.token) throw new Error('Not signed in with an admin token.');
    const url = `https://api.github.com/repos/${CATALOG_REPO_ADMIN}/${CATALOG_REPO_NAME}/contents/${repoPath}`;
    const opts = {
      method,
      headers: {
        Authorization: `Bearer ${state.admin.token}`,
        Accept: 'application/vnd.github+json',
        'X-GitHub-Api-Version': '2022-11-28'
      },
      cache: 'no-store'
    };
    if (body) {
      opts.headers['Content-Type'] = 'application/json';
      opts.body = JSON.stringify(body);
    }
    const res = await fetch(url, opts);
    if (!res.ok) {
      let detail = `HTTP ${res.status}`;
      try {
        const j = await res.json();
        if (j && j.message) detail = j.message;
      } catch { /* ignore */ }
      throw new Error(`GitHub API error: ${detail}`);
    }
    return res.json();
  }

  // =========================================================================
  // INDEXEDDB LOCAL DRAFTS (SHARED WITH CUSTOMER APP DB SCHEMA)
  // =========================================================================
  function openCatalogDB() {
    return new Promise((resolve, reject) => {
      if (typeof indexedDB === 'undefined') return reject(new Error('IndexedDB unavailable'));
      const req = indexedDB.open('satyanarayan_catalog_db', 1);
      req.onupgradeneeded = () => {
        if (!req.result.objectStoreNames.contains('local_products')) {
          req.result.createObjectStore('local_products', { keyPath: 'id' });
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
    });
  }

  async function loadLocalDrafts() {
    try {
      const db = await openCatalogDB();
      const rows = await new Promise((resolve, reject) => {
        const tx = db.transaction('local_products', 'readonly');
        const req = tx.objectStore('local_products').getAll();
        req.onsuccess = () => resolve(Array.isArray(req.result) ? req.result : []);
        req.onerror = () => reject(req.error);
      });
      rows.sort((a, b) => Date.parse(b.createdAt || 0) - Date.parse(a.createdAt || 0));
      state.admin.localItems = rows;
    } catch {
      state.admin.localItems = [];
    }
  }

  async function saveLocalDraft(item) {
    const db = await openCatalogDB();
    await new Promise((resolve, reject) => {
      const tx = db.transaction('local_products', 'readwrite');
      tx.objectStore('local_products').put(item);
      tx.oncomplete = resolve;
      tx.onerror = () => reject(tx.error);
    });
  }

  async function deleteLocalDraft(id) {
    const db = await openCatalogDB();
    await new Promise((resolve, reject) => {
      const tx = db.transaction('local_products', 'readwrite');
      tx.objectStore('local_products').delete(id);
      tx.oncomplete = resolve;
      tx.onerror = () => reject(tx.error);
    });
  }

  // =========================================================================
  // UI TOASTS, CONFIRM MODAL & NAVIGATION
  // =========================================================================
  const $ = (id) => (typeof document !== 'undefined' ? document.getElementById(id) : null);

  // --- Dialog accessibility engine -----------------------------------------
  // These five Admin dialogs (edit, lightbox, confirm, QR tag) used to open without moving
  // focus, so keyboard and screen-reader users stayed on the page underneath. Each open now
  // remembers its trigger, moves focus inside, keeps Tab inside, and restores focus on close.
  const FOCUSABLE_SELECTOR = [
    'a[href]', 'area[href]', 'button:not([disabled])', 'input:not([disabled]):not([type="hidden"])',
    'select:not([disabled])', 'textarea:not([disabled])', 'iframe', '[contenteditable="true"]',
    '[tabindex]:not([tabindex="-1"])'
  ].join(',');
  const dialogOpeners = new WeakMap();

  function focusablesIn(root) {
    if (!root || typeof root.querySelectorAll !== 'function') return [];
    return Array.from(root.querySelectorAll(FOCUSABLE_SELECTOR)).filter((el) => {
      if (el.hasAttribute('disabled') || el.getAttribute('aria-hidden') === 'true') return false;
      // Hidden controls are not tabbable, but an empty rect list only means "hidden" once the
      // page actually has a box tree (jsdom and pre-paint documents report none at all).
      if (typeof el.getClientRects === 'function' && typeof document.body?.getClientRects === 'function'
        && document.body.getClientRects().length > 0 && el.getClientRects().length === 0) return false;
      return true;
    });
  }

  function openDialog(id) {
    const modal = $(id);
    if (!modal) return null;
    if (modal.classList.contains('hidden')) {
      const opener = typeof document !== 'undefined' ? document.activeElement : null;
      if (opener && opener !== document.body && typeof document.contains === 'function' && document.contains(opener)) {
        dialogOpeners.set(modal, opener);
      }
    }
    modal.classList.remove('hidden');
    modal.dataset.dialogOpen = 'true';
    const [first] = focusablesIn(modal);
    if (first && typeof first.focus === 'function') first.focus();
    else if (typeof modal.focus === 'function') {
      modal.setAttribute('tabindex', '-1');
      modal.focus();
    }
    return modal;
  }

  function closeDialog(id) {
    const modal = $(id);
    if (!modal || modal.classList.contains('hidden')) return;
    modal.classList.add('hidden');
    delete modal.dataset.dialogOpen;
    const opener = dialogOpeners.get(modal);
    dialogOpeners.delete(modal);
    if (opener && typeof opener.focus === 'function' && typeof document.contains === 'function' && document.contains(opener)) {
      opener.focus();
    }
  }

  function openDialogStack() {
    return Array.from(document.querySelectorAll('[data-dialog-open="true"]'));
  }

  function trapDialogFocus(event) {
    const stack = openDialogStack();
    if (!stack.length) return;
    const active = stack[stack.length - 1];
    const focusables = focusablesIn(active);
    if (!focusables.length) {
      event.preventDefault();
      if (typeof active.focus === 'function') active.focus();
      return;
    }
    const first = focusables[0];
    const last = focusables[focusables.length - 1];
    const current = document.activeElement;
    if (!active.contains(current)) {
      event.preventDefault();
      (event.shiftKey ? last : first).focus();
      return;
    }
    if (event.shiftKey && current === first) {
      event.preventDefault();
      last.focus();
    } else if (!event.shiftKey && current === last) {
      event.preventDefault();
      first.focus();
    }
  }

  function showToast(msg, type = 'info') {
    const stack = $('toast-stack');
    if (!stack) return;
    const el = document.createElement('div');
    el.className = `toast ${type === 'success' ? 'toast-success' : type === 'alert' ? 'toast-alert' : type === 'error' ? 'toast-error' : ''}`;
    el.textContent = msg;
    stack.appendChild(el);
    setTimeout(() => {
      el.style.opacity = '0';
      el.style.transform = 'translateY(-6px)';
      setTimeout(() => el.remove(), 260);
    }, 3600);
  }

  let confirmCallback = null;
  function openConfirm(title, message, okLabel, onConfirm) {
    const modal = $('confirm-modal');
    if (!modal) return;
    $('confirm-title').textContent = title;
    $('confirm-msg').textContent = message;
    $('btn-confirm-ok').textContent = okLabel || 'Confirm';
    confirmCallback = onConfirm;
    openDialog('confirm-modal');
  }
  function closeConfirm() {
    closeDialog('confirm-modal');
    confirmCallback = null;
  }

  function switchView(viewName) {
    const valid = ['desk', 'catalog', 'exchanges', 'accuracy', 'settings'];
    if (!valid.includes(viewName)) return;
    state.activeView = viewName;
    valid.forEach((v) => {
      const el = $(`view-${v}`);
      if (!el) return;
      const on = v === viewName;
      el.classList.toggle('hidden', !on);
      if (on) {
        el.classList.remove('view-animate');
        requestAnimationFrame(() => el.classList.add('view-animate'));
      }
    });
    document.querySelectorAll('[data-view]').forEach((btn) => {
      const active = btn.dataset.view === viewName;
      btn.classList.toggle('is-active', active);
      if (active) btn.setAttribute('aria-current', 'page');
      else btn.removeAttribute('aria-current');
      // Nav buttons are links in spirit: the current one is the only one in the tab order.
      if (btn.closest('nav')) btn.setAttribute('tabindex', active ? '0' : '-1');
    });
    // Keep the URL in step with the visible view so the phone back chip, PWA shortcuts and a
    // cold launch all land on the same section (hashchange drives switchView from here).
    const hash = `#${viewName}`;
    if (typeof location !== 'undefined' && location.hash !== hash && typeof history !== 'undefined' && history.replaceState) {
      history.replaceState(null, '', hash);
    }
    // The phone shell has no tab bar; the back chip only matters outside the Desk home.
    if (typeof document !== 'undefined' && document.body) {
      document.body.classList.toggle('view-not-desk', viewName !== 'desk');
    }
    if (viewName === 'exchanges') renderExchangeComparison();
    if (viewName === 'accuracy') {
      renderMarketAccuracy();
      if (!state.accuracy.feeds.length && state.prices) {
        fetchMarketAccuracy(false).then(renderMarketAccuracy);
      }
    }
    if (viewName === 'catalog') {
      renderCatalog();
      updateAutoPriceHint();
    }
    if (viewName === 'settings') {
      updateCalculators();
      populateBillCatalogPicker();
      renderBillSlip();
      renderOrderBook();
      renderStatutoryPreview();
      updateDiagnostics();
    }
    window.scrollTo({ top: 0, behavior: 'instant' });
  }

  function switchSubtab(subtab) {
    const valid = ['calc', 'bill', 'orders', 'statutory', 'app'];
    if (!valid.includes(subtab)) return;
    state.activeSubtab = subtab;
    valid.forEach((s) => {
      const panel = $(`subpanel-${s}`);
      if (!panel) return;
      const on = s === subtab;
      panel.classList.toggle('hidden', !on);
      if (on) panel.removeAttribute('aria-hidden');
      else panel.setAttribute('aria-hidden', 'true');
    });
    document.querySelectorAll('[data-subtab]').forEach((btn) => {
      const on = btn.dataset.subtab === subtab;
      btn.classList.toggle('is-active', on);
      btn.setAttribute('aria-selected', on ? 'true' : 'false');
      btn.setAttribute('tabindex', on ? '0' : '-1');
    });
    if (subtab === 'calc') updateCalculators();
    if (subtab === 'bill') {
      populateBillCatalogPicker();
      renderBillSlip();
    }
    if (subtab === 'orders') renderOrderBook();
    if (subtab === 'statutory') renderStatutoryPreview();
    if (subtab === 'app') {
      updateDiagnostics();
      renderAdminInsights();
    }
  }

  // =========================================================================
  // LIVE BULLION & FX ENGINE (PARITY WITH CUSTOMER PRICE DESK)
  // =========================================================================
  async function fetchWithTimeout(url, ms = 4500) {
    const ctrl = new AbortController();
    const t = setTimeout(() => ctrl.abort(), ms);
    try {
      const res = await fetch(url, { signal: ctrl.signal, cache: 'no-store' });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      return await res.json();
    } finally {
      clearTimeout(t);
    }
  }

  async function raceTier(tier, timeoutMs, guard = null) {
    const attempts = tier.map(async (p) => {
      const json = await fetchWithTimeout(p.url, timeoutMs);
      const val = p.parse(json);
      if (!Number.isFinite(val) || val <= 0) throw new Error('invalid');
      if (guard && !guard(val)) throw new Error('guarded');
      const asOf = typeof p.parseAsOf === 'function' ? p.parseAsOf(json) : null;
      return { val, source: p.name, asOf, live: Boolean(p.live) };
    });
    return Promise.any(attempts);
  }

  async function fetchFromTiers(tiers, guard = null) {
    for (let i = 0; i < tiers.length; i++) {
      try {
        return await raceTier(tiers[i], i === 0 ? 3200 : 4000, guard);
      } catch { /* next tier */ }
    }
    throw new Error('all tiers failed');
  }

  function parseRateSnapshot(rawStr) {
    try {
      const raw = JSON.parse(rawStr);
      if (!raw || typeof raw !== 'object') return null;
      if (!spotInBand(raw.spotGold, 'gold') || !spotInBand(raw.spotSilver, 'silver')) return null;
      if (!validateUsdInr(raw.usdInr, null).ok) return null;
      // Discard legacy uncalibrated crypto-perpetual WS snapshots written by pre-v1.0.6 Admin builds.
      if (!raw.calibrated && typeof raw.goldSource === 'string' && /\bWS$/.test(raw.goldSource)) return null;
      return raw;
    } catch { return null; }
  }

  function readCachedRates() {
    return parseRateSnapshot(lsGet(STORAGE_KEYS.lastRates, 'null'));
  }

  // Read the Customer Desk's own live snapshot for parity auditing. Never compare Admin against
  // a snapshot that Admin itself just wrote to STORAGE_KEYS.lastRates.
  function readCustomerRatesSnapshot() {
    const dedicated = parseRateSnapshot(lsGet(STORAGE_KEYS.customerRates, 'null'));
    if (dedicated) return dedicated;
    const shared = readCachedRates();
    if (shared && shared.writer !== 'admin') return shared;
    return null;
  }

  // ---------------------------------------------------------------------------
  // CROSS-PWA PRICE PARITY
  // Both PWAs are served from the same origin, so the city choice and the last accepted
  // spot/FX snapshot live in the same localStorage. Reading the customer snapshot lets the admin
  // see (and prove) that the board they are quoting is bit-for-bit the one customers get.
  // ---------------------------------------------------------------------------
  function cityFromStorage() {
    const stored = lsGet(STORAGE_KEYS.city, '');
    return CITIES[stored] ? stored : '';
  }

  function rememberCity(cityId) {
    if (CITIES[cityId]) lsSet(STORAGE_KEYS.city, cityId);
  }

  // Compare this desk's board against the snapshot the Customer PWA actually priced from.
  // The customer side is always RECOMPUTED from that snapshot (never assumed equal), so a city
  // switch or a half-received tick cannot be reported as "identical" when the two boards differ.
  function computeCustomerParity(prices = state.prices, cached = readCustomerRatesSnapshot()) {
    if (!prices || !cached) return null;
    if (!Number.isFinite(cached.spotGold) || !Number.isFinite(cached.spotSilver) || !Number.isFinite(cached.usdInr)) return null;
    const customerCity = CITIES[cached.cityId] ? cached.cityId : state.cityId;
    const other = computeCityPrices(customerCity, cached.spotGold, cached.spotSilver, cached.usdInr);
    const pct = (a, b) => (b > 0 ? ((a - b) / b) * 100 : 0);
    const goldDiffPct = pct(prices.gold916, other.gold916);
    const silverDiffPct = pct(prices.silver999, other.silver999);
    const sameCity = (prices.cityId || state.cityId) === customerCity;
    const exact = sameCity
      && cached.spotGold === prices.spotGold
      && cached.spotSilver === prices.spotSilver
      && cached.usdInr === prices.usdInr;
    return {
      exact,
      sameCity,
      cityId: customerCity,
      cachedAt: Number(cached.ts) || 0,
      goldDiffPct, silverDiffPct,
      customer: { gold916: other.gold916, silver999: other.silver999 }
    };
  }

  function parityIsAlarmed(p = computeCustomerParity()) {
    if (!p || p.exact) return false;
    return Math.abs(p.goldDiffPct) > 0.01 || Math.abs(p.silverDiffPct) > 0.01;
  }

  function renderParityCard() {
    const box = $('parity-card');
    if (!box) return;
    const p = computeCustomerParity();
    const badge = $('parity-badge');
    const detail = $('parity-detail');
    const gold = $('parity-gold');
    const silver = $('parity-silver');
    const cityNote = $('parity-city');
    if (!p) {
      if (badge) { badge.textContent = 'No saved snapshot'; badge.className = 'pill'; }
      if (detail) detail.textContent = 'Open the Customer PWA once on this device to seed the shared snapshot, or wait for the next live tick.';
      if (gold) gold.textContent = '—';
      if (silver) silver.textContent = '—';
      if (cityNote) cityNote.textContent = '';
      return;
    }
    const city = CITIES[p.cityId] || CITIES.cuttack;
    const pct = (v) => `${v >= 0 ? '+' : ''}${v.toFixed(2)}%`;
    if (gold) gold.textContent = `${fmtINR(p.customer.gold916)} · ${pct(p.goldDiffPct)}`;
    if (silver) silver.textContent = `${fmtINR(p.customer.silver999)} · ${pct(p.silverDiffPct)}`;
    if (cityNote) cityNote.textContent = `Customer side: ${city.name}, ${city.state}`;
    if (badge) {
      badge.textContent = p.exact ? 'Identical' : (parityIsAlarmed(p) ? 'Different' : 'Within rounding');
      badge.className = `pill ${p.exact ? 'pill-green' : parityIsAlarmed(p) ? 'pill-red' : 'pill-gold'}`;
    }
    if (detail) {
      const age = p.cachedAt ? formatRelativeAge(Date.now() - p.cachedAt) : 'unknown age';
      if (p.exact) {
        detail.textContent = `Admin and Customer are pricing off the same live snapshot (${age}). Same spot, same USD/INR, same duty/GST, same rounding.`;
      } else if (!p.sameCity) {
        detail.textContent = `You are viewing ${(CITIES[state.cityId] || CITIES.cuttack).name}, but the last customer snapshot was priced for ${city.name}. Both PWAs share one city choice — switch back so a customer is never shown a different city's rate.`;
      } else {
        detail.textContent = `Customer snapshot is ${age}; the boards differ because the admin desk has a fresher tick. The customer board converges on its next live refresh — tap ↻ Sync to force it now.`;
      }
    }
  }

  function persistCachedRates() {
    if (!spotInBand(state.live.spotGold, 'gold') || !spotInBand(state.live.spotSilver, 'silver')) return;
    if (!validateUsdInr(state.live.usdInr, null).ok) return;
    lsSet(STORAGE_KEYS.lastRates, JSON.stringify({
      v: 2,
      calibrated: true,
      writer: 'admin',
      spotGold: roundSpot(state.live.spotGold),
      spotSilver: roundSpot(state.live.spotSilver),
      usdInr: roundFxRate(state.live.usdInr),
      fxSource: state.live.fxSource || '',
      fxLive: Boolean(state.live.fxLive),
      usdInrAsOf: state.live.usdInrAsOf || null,
      goldSource: state.live.goldSource || '',
      cityId: state.cityId,
      ts: Date.now()
    }));
  }

  function hydrateCachedRates() {
    const cached = readCachedRates();
    if (!cached) return;
    // Adopt the city the snapshot was priced for, so an admin who left the desk on Cuttack does
    // not silently show different ₹ from a customer board that was saved for Delhi.
    if (cached.cityId && CITIES[cached.cityId] && cached.cityId !== state.cityId) {
      state.cityId = cached.cityId;
      const sel = $('desk-city');
      if (sel && sel.value !== state.cityId) sel.value = state.cityId;
    }
    state.live.spotGold = cached.spotGold;
    state.live.spotSilver = cached.spotSilver;
    state.live.usdInr = cached.usdInr;
    state.live.fxSource = cached.fxSource || '';
    state.live.fxLive = Boolean(cached.fxLive);
    state.live.usdInrAsOf = cached.usdInrAsOf || null;
    state.live.goldSource = cached.goldSource || 'Cached';
    state.live.cachedTs = cached.ts || null;
    state.live.hydratedFromCache = true;
    state.live.lastLiveTs = 0;
    repriceAndRender(false);
  }

  async function refreshLiveFx(force = false) {
    if (state.live.fxInFlight) return state.live.fxInFlight;
    const now = Date.now();
    const hasRate = Number.isFinite(state.live.usdInr) && state.live.usdInr > 0;
    const age = now - state.live.lastFxSync;
    if (!force && hasRate && now - state.live.lastFxAttempt < FX_LIVE_REFRESH_MS) {
      return state.live.usdInr;
    }
    state.live.lastFxAttempt = now;
    const task = (async () => {
      let res = null;
      try {
        if (!hasRate) {
          // Cold load: hedge daily tiers if live tier is silent, while guaranteeing settlement
          // even if every live and daily feed fails (e.g. offline device).
          res = await new Promise((resolve) => {
            let settled = false;
            let dailyStarted = false;
            let dailySettled = false;
            let liveSettled = false;
            let hedgeTimer = null;
            const finish = (v) => {
              if (settled) return;
              settled = true;
              if (hedgeTimer) { clearTimeout(hedgeTimer); hedgeTimer = null; }
              resolve(v);
            };
            const startDaily = () => {
              if (dailyStarted || settled) return;
              dailyStarted = true;
              if (hedgeTimer) { clearTimeout(hedgeTimer); hedgeTimer = null; }
              fetchFromTiers(FX_TIERS.slice(1), (v) => validateUsdInr(v, state.live.usdInr).ok)
                .then((r) => { dailySettled = true; finish(r); })
                .catch(() => { dailySettled = true; if (liveSettled) finish(null); });
            };
            raceTier(FX_TIERS[0], 3500, (v) => validateUsdInr(v, state.live.usdInr).ok)
              .then((r) => {
                liveSettled = true;
                if (!settled) finish(r);
                else commitFxRate(r);
              })
              .catch(() => {
                liveSettled = true;
                if (dailySettled) finish(null);
                else startDaily();
              });
            hedgeTimer = setTimeout(startDaily, FX_DAILY_HEDGE_MS);
          });
        } else {
          res = await raceTier(FX_TIERS[0], 3500, (v) => validateUsdInr(v, state.live.usdInr).ok);
        }
      } catch {
        if (!hasRate || age > FX_DAILY_REFRESH_MS) {
          try {
            res = await fetchFromTiers(FX_TIERS.slice(1), (v) => validateUsdInr(v, state.live.usdInr).ok);
          } catch { /* keep held rate */ }
        }
      }
      if (res) commitFxRate(res);
      return state.live.usdInr;
    })();
    state.live.fxInFlight = task;
    try { return await task; } finally { state.live.fxInFlight = null; }
  }

  function fxFreshness(asOfTs, isLiveFeed, now = Date.now()) {
    const t = Number(asOfTs);
    const hasTs = Number.isFinite(t) && t > 0;
    const age = hasTs ? now - t : null;
    const fresh = hasTs && age <= FX_LIVE_MAX_AGE_MS;
    return { live: Boolean(isLiveFeed) && fresh, asOf: hasTs ? t : null, ageMs: hasTs ? Math.max(age, 0) : null };
  }

  function commitFxRate(res) {
    const check = validateUsdInr(res.val, state.live.usdInr);
    if (!check.ok) return;
    state.live.usdInr = roundFxRate(check.value);
    state.live.fxSource = res.source;
    state.live.fxLive = Boolean(res.live);
    state.live.usdInrAsOf = res.asOf || null;
    state.live.lastFxSync = Date.now();
    repriceAndRender(true);
  }

  function scheduleFxHeartbeat() {
    clearTimeout(state.live.fxTimer);
    if (typeof document !== 'undefined' && document.hidden) return;
    state.live.fxTimer = setTimeout(() => {
      refreshLiveFx(false).catch(() => {});
      scheduleFxHeartbeat();
    }, FX_LIVE_REFRESH_MS);
  }

  let metalsRestInFlight = false;
  async function syncMetalsRest(isManual = false) {
    if (metalsRestInFlight) return;
    metalsRestInFlight = true;
    try {
    let goldOk = false;
    let silverOk = false;
    // FX has its own in-flight guard and heartbeat; don't block metal polling on it.
    refreshLiveFx(isManual).catch(() => {});
    const goldPrev = state.live.lastLiveTs ? state.live.spotGold : null;
    const goldP = fetchFromTiers(GOLD_TIERS, (v) => acceptSpot(v, 'gold', goldPrev).ok)
      .then((res) => {
        const chk = acceptSpot(res.val, 'gold', goldPrev);
        if (chk.ok) {
          goldOk = true;
          state.live.spotGold = chk.value;
          state.live.goldSource = res.source;
          state.live.connected = true;
          state.live.lastSync = new Date();
          state.live.lastLiveTs = Date.now();
          state.live.hydratedFromCache = false;
          state.live.cachedTs = null;
          // Recalibrate the derivative stream against physical Swissquote / gold-api spot.
          // An unusable basis stays null so a crypto perpetual can never become the spot fallback.
          state.live.wsBasisGold = Number.isFinite(state.live.wsRawGold) && state.live.wsRawGold > 0
            ? calibrateWsBasis(state.live.spotGold, state.live.wsRawGold, 'gold')
            : null;
          repriceAndRender(true);
        }
      }).catch(() => {
        state.live.wsBasisGold = null;
      });
    const silverPrev = state.live.lastLiveTs ? state.live.spotSilver : null;
    const silverP = fetchFromTiers(SILVER_TIERS, (v) => acceptSpot(v, 'silver', silverPrev).ok)
      .then((res) => {
        const chk = acceptSpot(res.val, 'silver', silverPrev);
        if (chk.ok) {
          silverOk = true;
          state.live.spotSilver = chk.value;
          state.live.connected = true;
          state.live.lastSync = new Date();
          state.live.lastLiveTs = Date.now();
          state.live.hydratedFromCache = false;
          state.live.cachedTs = null;
          state.live.wsBasisSilver = Number.isFinite(state.live.wsRawSilver) && state.live.wsRawSilver > 0
            ? calibrateWsBasis(state.live.spotSilver, state.live.wsRawSilver, 'silver')
            : null;
          repriceAndRender(true);
        }
      }).catch(() => {
        state.live.wsBasisSilver = null;
      });
    await Promise.allSettled([goldP, silverP]);
    state.live.lastRestSync = Date.now();
    state.live.restFailStreak = (goldOk || silverOk)
      ? 0
      : Math.min((state.live.restFailStreak || 0) + 1, 5);
    if (isManual) showToast('Live market feeds synced.', 'success');
    } finally {
      metalsRestInFlight = false;
    }
  }

  function disconnectLiveWebSockets() {
    state.live.wsSockets.forEach((ws) => {
      try { ws.onclose = null; ws.onmessage = null; ws.close(); } catch { /* ignore */ }
    });
    state.live.wsSockets = [];
    state.live.wsConnected = false;
    state.live.wsWinner = '';
    state.live.wsRawGold = null;
    state.live.wsRawSilver = null;
    state.live.wsBasisGold = null;
    state.live.wsBasisSilver = null;
  }

  // Perpetual futures are not physical spot, even after applying a fixed basis.
  // Never let a derivative tick change spot or renew a quote's freshness.
  function applyWsTick(sym, mid, providerName = '', now = new Date()) {
    return false;
  }

  function ensureRestSyncTimer() {
    if (state.live.restTimer) return;
    state.live.restTimer = setInterval(() => {
      if (typeof document !== 'undefined' && document.hidden) return;
      const spotOpen = isGlobalSpotOpen();
      if (!spotOpen && state.live.wsSockets.length > 0) {
        disconnectLiveWebSockets();
        renderLiveStatusBadge();
      } else if (spotOpen && !state.live.wsConnected && state.live.wsSockets.length === 0) {
        connectLiveWebSockets();
      }
      const restAge = Date.now() - (state.live.lastRestSync || 0);
      // Use only actual spot quotes; no derivative tick can update the board.
      const targetMs = !spotOpen ? 60000 : (state.live.restFailStreak ? Math.min(60000, 1000 * Math.pow(2, Math.min(state.live.restFailStreak, 5))) : REST_FALLBACK_MS);
      if (restAge >= targetMs) {
        syncMetalsRest(false);
      }
    }, REST_FALLBACK_MS);
  }

  function connectLiveWebSockets() {
    // Keep REST polling alive without connecting to crypto-perpetual feeds.
    ensureRestSyncTimer();
  }

  function repriceAndRender(saveCache = true) {
    if (!Number.isFinite(state.live.spotGold) || !Number.isFinite(state.live.spotSilver) || !Number.isFinite(state.live.usdInr)) return;
    const prev = state.prices;
    state.prevPrices = prev;
    state.prices = computeCityPrices(state.cityId, state.live.spotGold, state.live.spotSilver, state.live.usdInr);
    if (saveCache && state.live.connected) persistCachedRates();
    renderDeskRates(prev);
    renderParityCard();
    if (state.activeView === 'catalog') updateAutoPriceHint();
    if (state.activeView === 'exchanges') renderExchangeComparison();
    if (state.activeView === 'settings' && state.activeSubtab === 'calc') updateCalculators();
    if (state.activeView === 'settings' && state.activeSubtab === 'bill') renderBillSlip();
    if (state.activeView === 'settings' && state.activeSubtab === 'statutory') renderStatutoryPreview();
  }

  function flashValue(el, diff) {
    if (!el || !diff) return;
    el.classList.remove('flash-up', 'flash-down');
    el.classList.add(diff > 0 ? 'flash-up' : 'flash-down');
    clearTimeout(el._ft);
    el._ft = setTimeout(() => el.classList.remove('flash-up', 'flash-down'), 550);
  }

  function renderDeskRates(prev = null) {
    const p = state.prices;
    renderLiveStatusBadge();
    if (!p) return;

    const gDiff = prev ? p.gold999ExGst - prev.gold999ExGst : 0;
    const sDiff = prev ? p.silver999ExGst - prev.silver999ExGst : 0;
    const gBidDiff = prev && Number.isFinite(p.gold999BidExGst) && Number.isFinite(prev.gold999BidExGst)
      ? p.gold999BidExGst - prev.gold999BidExGst : 0;
    const sBidDiff = prev && Number.isFinite(p.silver999BidExGst) && Number.isFinite(prev.silver999BidExGst)
      ? p.silver999BidExGst - prev.silver999BidExGst : 0;

    const setVal = (id, text, diff = 0) => {
      const el = $(id);
      if (!el) return;
      if (el.textContent !== text) {
        el.textContent = text;
        if (diff) flashValue(el, diff);
      }
    };

    // Ask = sell (retail board). Bid = buy (buyback board). Both are ex-GST headline with
    // GST-inclusive per-gram on the sub-line (matching the Customer Desk's GST row).
    setVal('r-g999-ex', fmtINR(p.gold999ExGst), gDiff);
    setVal('r-g999-gst', `Ask incl. GST: ${fmtINR(p.gold999)} · 1g: ${fmtINR(p.gold999Gram, 2)}`);
    setVal('r-g999-bid-ex', fmtINR(p.gold999BidExGst), gBidDiff);
    setVal('r-g999-bid-gst', `Bid incl. GST: ${fmtINR(p.gold999Bid)} · 1g: ${fmtINR(p.gold999BidGram, 2)}`);

    setVal('r-g995-ex', fmtINR(p.gold995ExGst), gDiff);
    setVal('r-g995-gst', `Ask incl. GST: ${fmtINR(p.gold995)} · 1g: ${fmtINR(p.gold995Gram, 2)}`);
    setVal('r-g995-bid-ex', fmtINR(p.gold995BidExGst), gBidDiff);
    setVal('r-g995-bid-gst', `Bid incl. GST: ${fmtINR(p.gold995Bid)} · 1g: ${fmtINR(p.gold995BidGram, 2)}`);

    setVal('r-g916-ex', fmtINR(p.gold916ExGst), gDiff);
    setVal('r-g916-gst', `Ask incl. GST: ${fmtINR(p.gold916)} · 1g: ${fmtINR(p.gold916Gram, 2)}`);
    setVal('r-g916-bid-ex', fmtINR(p.gold916BidExGst), gBidDiff);
    setVal('r-g916-bid-gst', `Bid incl. GST: ${fmtINR(p.gold916Bid)} · 1g: ${fmtINR(p.gold916BidGram, 2)}`);

    setVal('r-g750-ex', fmtINR(p.gold18ExGst), gDiff);
    setVal('r-g750-gst', `Ask incl. GST: ${fmtINR(p.gold18)} · 1g: ${fmtINR(p.gold18Gram, 2)}`);
    setVal('r-g750-bid-ex', fmtINR(p.gold18BidExGst), gBidDiff);
    setVal('r-g750-bid-gst', `Bid incl. GST: ${fmtINR(p.gold18Bid)} · 1g: ${fmtINR(p.gold18BidGram, 2)}`);

    setVal('r-s999-ex', fmtINR(p.silver999ExGst), sDiff);
    setVal('r-s999-gst', `Ask incl. GST: ${fmtINR(p.silver999)} · 1g: ${fmtINR(p.silver999Gram, 2)}`);
    setVal('r-s999-bid-ex', fmtINR(p.silver999BidExGst), sBidDiff);
    setVal('r-s999-bid-gst', `Bid incl. GST: ${fmtINR(p.silver999Bid)} · 1g: ${fmtINR(p.silver999BidGram, 2)}`);

    setVal('r-s925-ex', fmtINR(p.silver925ExGst), sDiff);
    setVal('r-s925-gst', `Ask incl. GST: ${fmtINR(p.silver925)} · 1g: ${fmtINR(p.silver925Gram, 2)}`);
    setVal('r-s925-bid-ex', fmtINR(p.silver925BidExGst), sBidDiff);
    setVal('r-s925-bid-gst', `Bid incl. GST: ${fmtINR(p.silver925Bid)} · 1g: ${fmtINR(p.silver925BidGram, 2)}`);

    setVal('r-s750-ex', fmtINR(p.silver750ExGst), sDiff);
    setVal('r-s750-gst', `Ask incl. GST: ${fmtINR(p.silver750)} · 1g: ${fmtINR(p.silver750Gram, 2)}`);
    setVal('r-s750-bid-ex', fmtINR(p.silver750BidExGst), sBidDiff);
    setVal('r-s750-bid-gst', `Bid incl. GST: ${fmtINR(p.silver750Bid)} · 1g: ${fmtINR(p.silver750BidGram, 2)}`);

    setVal('silver-mcx-badge', `MCX: ${fmtINR(p.silverMCX)}`);
    setVal('gold-source-badge', state.live.goldSource || 'Live');

    const gStat = statutoryRatesFor('gold');
    const sStat = statutoryRatesFor('silver');
    setVal('gold-calib-note', `Ask ${formatSpreadPct(gStat.retailPremiumPct)} · Bid ${formatSpreadPct(gStat.buyPremiumPct)} board spread · ${statutoryLabel('gold')}`);
    setVal('silver-calib-note', `Ask ${formatSpreadPct(sStat.retailPremiumPct)} · Bid ${formatSpreadPct(sStat.buyPremiumPct)} board spread · ${statutoryLabel('silver')}`);

    setVal('r-spot-gold', `${fmtUSD(p.spotGold)}/oz`, gDiff);
    setVal('r-spot-gold-g', `Per gram: ${fmtUSD(p.spotGold / TROY_OZ_TO_GRAMS)}`);
    setVal('r-spot-silver', `${fmtUSD(p.spotSilver)}/oz`, sDiff);
    setVal('r-spot-silver-g', `Per gram: ${fmtUSD(p.spotSilver / TROY_OZ_TO_GRAMS)}`);

    setVal('fx-val', `₹${Number(p.usdInr).toFixed(2)}`);
    const fxFresh = fxFreshness(state.live.usdInrAsOf, state.live.fxLive);
    const fxAsOfLabel = (() => {
      const ts = Number(state.live.usdInrAsOf);
      if (!Number.isFinite(ts) || ts <= 0) return '';
      try { return ` · as of ${new Date(ts).toLocaleDateString('en-IN', { day: 'numeric', month: 'short' })}`; } catch { return ''; }
    })();
    setVal('fx-meta', `${fxFresh.live ? 'Live' : 'Daily'} · ${state.live.fxSource || 'reference'}${fxFresh.live ? '' : fxAsOfLabel}`);
    setVal('fx-xau', `${fmtUSD(p.spotGold)}/oz`);
    setVal('fx-xag', `${fmtUSD(p.spotSilver)}/oz`);

    const statShort = gStat.importDutyPct === sStat.importDutyPct && gStat.gstPct === sStat.gstPct
      ? `${gStat.importDutyPct}% + ${gStat.gstPct}%`
      : `Au ${gStat.importDutyPct}% · Ag ${sStat.importDutyPct}%`;
    const statSub = `Ask Au ${formatSpreadPct(gStat.retailPremiumPct)} / Ag ${formatSpreadPct(sStat.retailPremiumPct)} · Bid Au ${formatSpreadPct(gStat.buyPremiumPct)} / Ag ${formatSpreadPct(sStat.buyPremiumPct)}`;
    setVal('fx-statutory', statShort);
    setVal('kpi-statutory', statShort);
    setVal('kpi-statutory-sub', statSub);
    setVal('calc-gst-label', String(gStat.gstPct));
    setVal('ex-duty-label', String(gStat.importDutyPct));
  }

  function renderLiveStatusBadge() {
    const pill = $('live-status-pill');
    const sub = $('rates-freshness-sub');
    const offlineBanner = $('offline-banner');
    const offlineText = $('offline-banner-text');
    const online = typeof navigator === 'undefined' ? true : navigator.onLine;
    const liveTs = state.live.lastSync ? state.live.lastSync.getTime() : 0;
    const cacheTs = Number(state.live.cachedTs) || 0;
    const isFresh = liveTs > 0 && (Date.now() - liveTs) <= LIVE_TICK_FRESH_MS;

    if (pill) {
      const spotOpen = isGlobalSpotOpen();
      if (!online) {
        pill.className = 'pill pill-red';
        pill.innerHTML = '<span class="dot dot-red"></span>Offline';
      } else if (isFresh && !spotOpen) {
        pill.className = 'pill pill-gold';
        pill.innerHTML = '<span class="dot dot-gold"></span>Spot Closed';
      } else if (isFresh) {
        pill.className = 'pill pill-green';
        pill.innerHTML = `<span class="dot dot-green dot-pulse"></span>${escapeHtml(state.live.wsWinner ? `${state.live.wsWinner} Live` : 'Live')}`;
      } else if (cacheTs) {
        pill.className = 'pill pill-gold';
        pill.innerHTML = '<span class="dot dot-gold"></span>Saved Snapshot';
      } else {
        pill.className = 'pill';
        pill.innerHTML = '<span class="dot"></span>Connecting…';
      }
    }

    if (sub) {
      const city = CITIES[state.cityId] || CITIES.cuttack;
      if (liveTs) {
        sub.textContent = `${city.name}, ${city.state} · Updated ${formatRelativeAge(Date.now() - liveTs)} · ${statutoryLabel('gold')}`;
      } else if (cacheTs) {
        sub.textContent = `${city.name}, ${city.state} · Saved snapshot (${formatRelativeAge(Date.now() - cacheTs)}, not live)`;
      } else {
        sub.textContent = `${city.name}, ${city.state} · Connecting to live bullion & FX feeds…`;
      }
    }

    if (offlineBanner && offlineText) {
      if (!online || state.admin.offlineSession) {
        offlineBanner.classList.remove('hidden');
        offlineText.textContent = !online
          ? 'You are offline. Viewing cached rates & catalogue — new jewellery can still be saved as Local Drafts and published once back online.'
          : 'Offline Admin Session active. Tap Sync or Publish once internet reconnects to re-verify with GitHub.';
      } else {
        offlineBanner.classList.add('hidden');
      }
    }
  }

  function renderClockAndMarket() {
    const clock = $('header-clock');
    if (clock) {
      clock.textContent = `${new Intl.DateTimeFormat('en-IN', {
        timeZone: 'Asia/Kolkata',
        day: '2-digit', month: 'short', hour: '2-digit', minute: '2-digit', second: '2-digit', hour12: true
      }).format(new Date())} IST`;
    }
    const mkt = $('header-market-pill');
    if (mkt) {
      const parts = new Intl.DateTimeFormat('en-US', {
        timeZone: 'Asia/Kolkata', weekday: 'short', hour: '2-digit', minute: '2-digit', hour12: false, hourCycle: 'h23'
      }).formatToParts(new Date());
      const wd = parts.find((x) => x.type === 'weekday')?.value || '';
      const h = (Number(parts.find((x) => x.type === 'hour')?.value || 0)) % 24;
      const m = Number(parts.find((x) => x.type === 'minute')?.value || 0);
      const mins = h * 60 + m;
      const isWeekend = wd === 'Sat' || wd === 'Sun';
      const mcxOpen = !isWeekend && mins >= 540 && mins <= 1410;
      mkt.textContent = isWeekend ? 'MCX Weekend Closed' : mcxOpen ? 'MCX Open' : 'MCX After Hours';
    }
    const spotOpen = isGlobalSpotOpen();
    if (state.live.lastGlobalSpotOpen !== null && state.live.lastGlobalSpotOpen !== spotOpen) {
      if (spotOpen) {
        connectLiveWebSockets();
        syncMetalsRest(false);
      } else {
        disconnectLiveWebSockets();
        syncMetalsRest(false);
      }
      renderLiveStatusBadge();
    }
    state.live.lastGlobalSpotOpen = spotOpen;
  }

  // =========================================================================
  // STATUTORY DUTY & GST LOADER + LIVE GITHUB PUBLISHER
  // =========================================================================
  async function loadStatutoryRates(populateForm = true) {
    try {
      // Tolerate both cache shapes: the shared localStorage key is read by both PWAs, and the
      // customer desk stores { fetchedAt, rates } while older admin builds stored the bare payload.
      const parsed = JSON.parse(lsGet(STORAGE_KEYS.statutoryRates, 'null'));
      const cached = sanitizeStatutoryPayload(parsed && (parsed.rates || parsed));
      if (cached && !state.statutory) state.statutory = cached;
    } catch { /* ignore */ }

    try {
      const res = await fetch(`${STATUTORY_FETCH_PATH}?t=${Date.now()}`, { cache: 'no-store' });
      if (res.ok) {
        const raw = await res.json();
        const clean = sanitizeStatutoryPayload(raw);
        if (clean) {
          state.statutory = clean;
          state.statutoryRaw = raw;
          lsSet(STORAGE_KEYS.statutoryRates, JSON.stringify({ fetchedAt: Date.now(), rates: clean }));
        }
      }
    } catch { /* keep cached or default */ }

    if (populateForm) populateStatutoryForm();
    repriceAndRender(false);
    renderStatutoryNotice();
  }

  function populateStatutoryForm() {
    const g = statutoryRatesFor('gold');
    const s = statutoryRatesFor('silver');
    const set = (id, v) => { const el = $(id); if (el) el.value = String(v); };
    set('st-gold-duty', g.importDutyPct);
    set('st-gold-gst', g.gstPct);
    set('st-gold-spread', g.retailPremiumPct);
    set('st-gold-buy-spread', g.buyPremiumPct);
    set('st-gold-eff', g.effectiveFrom);
    set('st-gold-ver', g.verifiedOn);
    set('st-gold-note', g.note);
    set('st-silver-duty', s.importDutyPct);
    set('st-silver-gst', s.gstPct);
    set('st-silver-spread', s.retailPremiumPct);
    set('st-silver-buy-spread', s.buyPremiumPct);
    set('st-silver-eff', s.effectiveFrom);
    set('st-silver-ver', s.verifiedOn);
    set('st-silver-note', s.note);
    renderStatutoryPreview();
  }

  function readStatutoryFormDraft() {
    const readNum = (id) => {
      const raw = $(id)?.value;
      return raw === undefined || raw === null || String(raw).trim() === '' ? NaN : Number(raw);
    };
    return {
      gold: {
        importDutyPct: readNum('st-gold-duty'),
        gstPct: readNum('st-gold-gst'),
        retailPremiumPct: readNum('st-gold-spread'),
        buyPremiumPct: readNum('st-gold-buy-spread'),
        effectiveFrom: ($('st-gold-eff')?.value || '').trim(),
        verifiedOn: ($('st-gold-ver')?.value || '').trim(),
        note: ($('st-gold-note')?.value || '').trim(),
        sources: statutoryRatesFor('gold').sources
      },
      silver: {
        importDutyPct: readNum('st-silver-duty'),
        gstPct: readNum('st-silver-gst'),
        retailPremiumPct: readNum('st-silver-spread'),
        buyPremiumPct: readNum('st-silver-buy-spread'),
        effectiveFrom: ($('st-silver-eff')?.value || '').trim(),
        verifiedOn: ($('st-silver-ver')?.value || '').trim(),
        note: ($('st-silver-note')?.value || '').trim(),
        sources: statutoryRatesFor('silver').sources
      }
    };
  }

  function renderStatutoryPreview() {
    const draft = readStatutoryFormDraft();
    const check = validateStatutoryDraft(draft);
    const errEl = $('st-error');
    if (errEl) {
      if (!check.ok) {
        errEl.textContent = check.errors.join(' ');
        errEl.classList.remove('hidden');
      } else {
        errEl.classList.add('hidden');
      }
    }
    if (!check.ok || !state.prices) return;
    const current = computeCityPrices('cuttack', state.live.spotGold, state.live.spotSilver, state.live.usdInr);
    const preview = computeCityPrices('cuttack', state.live.spotGold, state.live.spotSilver, state.live.usdInr, { statutory: check.payload });
    const paint = (valId, diffId, nextAsk, curAsk, nextBid, curBid) => {
      const d = nextAsk - curAsk;
      const dBid = nextBid - curBid;
      const ve = $(valId);
      const de = $(diffId);
      if (ve) ve.textContent = `Ask ${fmtINR(nextAsk)} · Bid ${fmtINR(nextBid)}`;
      if (de) {
        const fmtD = (x) => (x === 0 ? 'no change' : `${x > 0 ? '+' : '−'}${fmtINR(Math.abs(x))}`);
        // Show "gree" indicator for price increases (green), "red" for decreases
        const isUp = d > 0 || dBid > 0;
        const isDown = d < 0 || dBid < 0;
        const label = isUp ? 'gree' : (isDown ? 'red' : '');
        de.textContent = label ? `${label}: Ask ${fmtD(d)} · Bid ${fmtD(dBid)}` : `Ask ${fmtD(d)} · Bid ${fmtD(dBid)} vs live`;
        de.style.color = (d === 0 && dBid === 0) ? 'var(--text-dim)' : (d >= 0 && dBid >= 0) ? 'var(--green-soft)' : 'var(--red-soft)';
      }
    };
    paint('st-prev-g999', 'st-diff-g999', preview.gold999, current.gold999, preview.gold999Bid, current.gold999Bid);
    paint('st-prev-g916', 'st-diff-g916', preview.gold916, current.gold916, preview.gold916Bid, current.gold916Bid);
    paint('st-prev-s999', 'st-diff-s999', preview.silver999, current.silver999, preview.silver999Bid, current.silver999Bid);

    const summaryEl = $('st-spread-summary');
    if (summaryEl) {
      summaryEl.textContent = `Cuttack ex-GST board: Gold 24K ask ${fmtINR(preview.gold999ExGst)}/10g (${formatSpreadPct(check.payload.gold.retailPremiumPct)}) bid ${fmtINR(preview.gold999BidExGst)}/10g (${formatSpreadPct(check.payload.gold.buyPremiumPct)}) · Silver 999 ask ${fmtINR(preview.silver999ExGst)}/kg (${formatSpreadPct(check.payload.silver.retailPremiumPct)}) bid ${fmtINR(preview.silver999BidExGst)}/kg (${formatSpreadPct(check.payload.silver.buyPremiumPct)}).`;
    }
  }

  function renderStatutoryNotice() {
    const box = $('acc-statutory-notice');
    if (!box) return;
    if (statutoryIsStale()) {
      const g = statutoryRatesFor('gold');
      box.textContent = `Statutory duty/GST was last verified on ${g.verifiedOn} (> ${STATUTORY_REVIEW_DAYS} days ago). Review Government of India notifications in Tools & Rules → Duty & GST Publisher.`;
      box.classList.remove('hidden');
    } else {
      box.classList.add('hidden');
    }
  }

  async function publishStatutoryRatesToGitHub() {
    const draft = readStatutoryFormDraft();
    const check = validateStatutoryDraft(draft);
    if (!check.ok) {
      showToast(check.errors[0], 'error');
      return;
    }
    const btn = $('btn-st-publish');
    if (btn) { btn.disabled = true; btn.textContent = 'Publishing…'; }
    try {
      let sha = null;
      try {
        const meta = await ghContentsRequest('GET', `${STATUTORY_REPO_PATH}?ref=${CATALOG_REPO_BRANCH}`);
        sha = meta && meta.sha ? meta.sha : null;
      } catch { /* file may not exist */ }

      const today = todayIstIso();
      const fileContent = {
        _comment: 'Statutory landing costs and Cuttack retail board spread used to price gold & silver in INR. Update this file when the Government of India changes customs duty/GST or when adjusting the local retail board spread — both Customer & Admin PWAs pick it up on the next load, no code change needed. Verify statutory changes against a primary source before publishing.',
        updatedAt: today,
        gold: check.payload.gold,
        silver: check.payload.silver
      };
      const putBody = {
        message: `Update statutory duty/GST & board spread (Au duty ${check.payload.gold.importDutyPct}% GST ${check.payload.gold.gstPct}% ask ${formatSpreadPct(check.payload.gold.retailPremiumPct)} bid ${formatSpreadPct(check.payload.gold.buyPremiumPct)}, Ag duty ${check.payload.silver.importDutyPct}% GST ${check.payload.silver.gstPct}% ask ${formatSpreadPct(check.payload.silver.retailPremiumPct)} bid ${formatSpreadPct(check.payload.silver.buyPremiumPct)})`,
        content: utf8ToBase64(`${JSON.stringify(fileContent, null, 2)}\n`),
        branch: CATALOG_REPO_BRANCH
      };
      if (sha) putBody.sha = sha;
      await ghContentsRequest('PUT', STATUTORY_REPO_PATH, putBody);

      state.statutory = check.payload;
      lsSet(STORAGE_KEYS.statutoryRates, JSON.stringify({ fetchedAt: Date.now(), rates: check.payload }));
      repriceAndRender(true);
      renderStatutoryNotice();
      renderStatutoryPreview();
      logAudit('Published statutory rates', `Duty ${check.payload.gold.importDutyPct}% · GST ${check.payload.gold.gstPct}% · placed live`);
      showToast('Published catalog/statutory-rates.json! Both Customer & Admin PWAs will use the new rates & spreads.', 'success');
    } catch (err) {
      showToast(err?.message || 'Could not publish statutory rates.', 'error');
    } finally {
      if (btn) { btn.disabled = false; btn.textContent = 'Publish Rates & Spreads to GitHub'; }
    }
  }

  // =========================================================================
  // JEWELLERY CATALOGUE STUDIO: UPLOAD, EDIT, DRAFTS & GITHUB SYNC
  // =========================================================================
  async function loadPublishedCatalog() {
    try {
      const res = await fetch(`${CATALOG_MANIFEST_FETCH_PATH}?t=${Date.now()}`, { cache: 'no-store' });
      if (res.ok) {
        const data = await res.json();
        if (Array.isArray(data)) {
          state.admin.publishedItems = data
            .filter((p) => p && typeof p === 'object' && typeof p.id === 'string' && typeof p.name === 'string')
            .map((p) => ({
              ...p,
              media: Array.isArray(p.media)
                ? p.media
                    .map((m) => {
                      const clean = sanitizeCatalogMediaUrl(m && m.src);
                      return clean.startsWith(CATALOG_MEDIA_PREFIX)
                        ? {
                            type: m && m.type === 'video' ? 'video' : 'image',
                            src: clean,
                            mime: typeof (m && m.mime) === 'string' ? m.mime : ''
                          }
                        : null;
                    })
                    .filter(Boolean)
                : []
            }));
        }
      }
    } catch { /* offline or empty */ }
  }

  async function refreshAllCatalog() {
    await Promise.all([loadPublishedCatalog(), loadLocalDrafts()]);
    renderCatalog();
    updateAdminKpis();
  }

  function updateAdminKpis() {
    const liveN = state.admin.publishedItems.length;
    const draftN = state.admin.localItems.length;
    const set = (id, v) => { const el = $(id); if (el) el.textContent = String(v); };
    set('kpi-live-items', liveN);
    set('kpi-draft-items', draftN);
    set('studio-live-count', liveN);
    set('studio-draft-count', draftN);
    set('diag-drafts', draftN);

    const hasDrafts = draftN > 0;
    ['nav-draft-badge', 'mnav-draft-badge'].forEach((id) => {
      const el = $(id);
      if (!el) return;
      el.textContent = String(draftN);
      el.classList.toggle('hidden', !hasDrafts);
    });
    const pubAll = $('btn-publish-all-drafts');
    const deskPub = $('btn-desk-publish-drafts');
    if (pubAll) {
      pubAll.classList.toggle('hidden', !hasDrafts);
      pubAll.textContent = `Publish All Drafts (${draftN})`;
    }
    if (deskPub) {
      deskPub.classList.toggle('hidden', !hasDrafts);
      deskPub.textContent = `Publish ${draftN} Draft${draftN > 1 ? 's' : ''}`;
    }
  }

  function setUploadProgress(visible, text = '', pct = 0) {
    const wrap = $('upload-progress');
    if (wrap) wrap.classList.toggle('hidden', !visible);
    if ($('upload-progress-text')) $('upload-progress-text').textContent = text;
    if ($('upload-progress-pct')) $('upload-progress-pct').textContent = `${Math.round(pct)}%`;
    if ($('upload-progress-bar')) $('upload-progress-bar').style.width = `${Math.max(0, Math.min(100, pct))}%`;
  }

  function renderPendingFiles() {
    const wrap = $('upload-previews');
    if (!wrap) return;
    if (!state.admin.pendingFiles.length) {
      wrap.classList.add('hidden');
      wrap.innerHTML = '';
      return;
    }
    wrap.classList.remove('hidden');
    wrap.innerHTML = state.admin.pendingFiles.map((f, idx) => {
      const tag = f.type === 'video'
        ? `<video src="${escapeHtml(f.previewUrl)}" muted playsinline></video>`
        : `<img src="${escapeHtml(f.previewUrl)}" alt="${escapeHtml(f.file.name)}" />`;
      return `
        <div class="media-thumb">
          ${tag}
          <span>${f.type === 'video' ? 'VID' : 'IMG'} · ${escapeHtml(formatFileBytes(f.file.size))}</span>
          <button type="button" class="media-remove" data-remove-pending="${idx}" aria-label="Remove">✕</button>
        </div>
      `;
    }).join('');
  }

  function classifyMediaFile(file) {
    const rawMime = String((file && file.type) || '').toLowerCase().trim();
    if (ALLOWED_IMAGE_MIME.test(rawMime)) {
      return { type: 'image', mime: rawMime === 'image/jpg' ? 'image/jpeg' : rawMime };
    }
    if (ALLOWED_VIDEO_MIME.test(rawMime)) {
      return { type: 'video', mime: rawMime };
    }
    // Some Android/Windows pickers leave file.type blank or send octet-stream for videos/photos.
    if (!rawMime || rawMime === 'application/octet-stream') {
      const ext = (String((file && file.name) || '').toLowerCase().match(/\.([a-z0-9]+)$/) || [])[1] || '';
      const map = {
        jpg: ['image', 'image/jpeg'],
        jpeg: ['image', 'image/jpeg'],
        png: ['image', 'image/png'],
        webp: ['image', 'image/webp'],
        gif: ['image', 'image/gif'],
        mp4: ['video', 'video/mp4'],
        m4v: ['video', 'video/mp4'],
        webm: ['video', 'video/webm'],
        mov: ['video', 'video/quicktime']
      };
      if (map[ext]) return { type: map[ext][0], mime: map[ext][1] };
    }
    return null;
  }

  function clearPendingFiles() {
    state.admin.pendingFiles.forEach((f) => { try { URL.revokeObjectURL(f.previewUrl); } catch { /* ignore */ } });
    state.admin.pendingFiles = [];
    if ($('upload-media-input')) $('upload-media-input').value = '';
    if ($('upload-camera-input')) $('upload-camera-input').value = '';
    if ($('upload-video-input')) $('upload-video-input').value = '';
    renderPendingFiles();
  }

  function addPendingFiles(fileList) {
    const files = Array.from(fileList || []);
    for (const file of files) {
      if (state.admin.pendingFiles.length >= MAX_MEDIA_PER_ITEM) {
        showToast(`Maximum ${MAX_MEDIA_PER_ITEM} files per item.`, 'alert');
        break;
      }
      const info = classifyMediaFile(file);
      if (!info) {
        showToast(`Unsupported file "${file.name}". Use JPG, PNG, WebP, GIF, MP4, WebM, or MOV.`, 'alert');
        continue;
      }
      const isImg = info.type === 'image';
      const isVid = info.type === 'video';
      if (isImg && file.size > MAX_IMAGE_BYTES) {
        showToast(`Image "${file.name}" exceeds 12 MB.`, 'alert');
        continue;
      }
      if (isVid && file.size > MAX_VIDEO_LOCAL_BYTES) {
        showToast(`Video "${file.name}" exceeds 50 MB.`, 'alert');
        continue;
      }
      state.admin.pendingFiles.push({
        file,
        type: info.type,
        mime: info.mime,
        previewUrl: URL.createObjectURL(file)
      });
    }
    renderPendingFiles();
  }

  async function optimizeImageForPublish(blob, mime) {
    if (mime === 'image/gif' || blob.size <= 350 * 1024) {
      return { blob, mime, ext: mediaExtFromFile({ type: mime }) };
    }
    try {
      const url = URL.createObjectURL(blob);
      try {
        const img = await new Promise((resolve, reject) => {
          const el = new Image();
          el.onload = () => resolve(el);
          el.onerror = reject;
          el.src = url;
        });
        const maxDim = 1600;
        const scale = Math.min(1, maxDim / Math.max(img.naturalWidth || 1, img.naturalHeight || 1));
        const canvas = document.createElement('canvas');
        canvas.width = Math.max(1, Math.round((img.naturalWidth || 1) * scale));
        canvas.height = Math.max(1, Math.round((img.naturalHeight || 1) * scale));
        canvas.getContext('2d').drawImage(img, 0, 0, canvas.width, canvas.height);
        const outBlob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/webp', 0.86));
        if (outBlob && outBlob.size > 0 && outBlob.size < blob.size) {
          return { blob: outBlob, mime: 'image/webp', ext: 'webp' };
        }
      } finally {
        URL.revokeObjectURL(url);
      }
    } catch { /* fallback to original */ }
    return { blob, mime, ext: mediaExtFromFile({ type: mime }) };
  }

  async function fetchRemoteCatalogFromGitHub() {
    try {
      const file = await ghContentsRequest('GET', `${CATALOG_MANIFEST_REPO_PATH}?ref=${CATALOG_REPO_BRANCH}`);
      const list = JSON.parse(base64ToUtf8(file.content));
      return { sha: file.sha, items: Array.isArray(list) ? list : [] };
    } catch (err) {
      if (/404|Not Found/i.test(err.message || '')) return { sha: null, items: [] };
      throw err;
    }
  }

  async function publishItemToGitHub(item, mediaBlobs) {
    const cleanedId = String(item.id || '').replace(/[^a-zA-Z0-9_-]/g, '').replace(/^[^a-zA-Z0-9]+/, '');
    const safeId = cleanedId || `prod-${Date.now()}`;
    const totalSteps = mediaBlobs.length + 2;
    let done = 0;
    const publishedMedia = [];

    for (let i = 0; i < mediaBlobs.length; i++) {
      const entry = mediaBlobs[i];
      const isVideo = entry.type === 'video';
      if (isVideo && entry.blob.size > MAX_VIDEO_PUBLISH_BYTES) {
        throw new Error(`Video "${entry.name || 'clip'}" exceeds the 20 MB website publish limit.`);
      }
      setUploadProgress(true, `Uploading ${isVideo ? 'video' : 'photo'} ${i + 1} of ${mediaBlobs.length}…`, (done / totalSteps) * 100);
      let uploadBlob = entry.blob;
      let uploadMime = entry.mime || entry.blob.type || (isVideo ? 'video/mp4' : 'image/jpeg');
      let ext = mediaExtFromFile({ type: uploadMime });
      if (!isVideo) {
        const opt = await optimizeImageForPublish(entry.blob, uploadMime);
        uploadBlob = opt.blob;
        uploadMime = opt.mime;
        ext = opt.ext;
      }
      const mediaPath = `${CATALOG_MEDIA_PREFIX}${safeId}-${i}.${ext}`;
      const mediaPut = {
        message: `Add jewellery media for ${item.name}`,
        content: await blobToBase64(uploadBlob),
        branch: CATALOG_REPO_BRANCH
      };
      try {
        await ghContentsRequest('PUT', mediaPath, mediaPut);
      } catch (err) {
        if (/HTTP 422|"sha" wasn't supplied/i.test(err && err.message ? err.message : '')) {
          const meta = await ghContentsRequest('GET', `${mediaPath}?ref=${CATALOG_REPO_BRANCH}`);
          if (meta && meta.sha) {
            await ghContentsRequest('PUT', mediaPath, { ...mediaPut, sha: meta.sha });
          } else {
            throw err;
          }
        } else {
          throw err;
        }
      }
      publishedMedia.push({ type: isVideo ? 'video' : 'image', src: mediaPath, mime: uploadMime });
      done += 1;
    }

    setUploadProgress(true, 'Updating catalog/products.json…', (done / totalSteps) * 100);
    const remote = await fetchRemoteCatalogFromGitHub();
    done += 1;

    const record = {
      id: safeId,
      name: item.name,
      category: item.category,
      purity: item.purity || '',
      weight: Number(item.weight) || 0,
      ...resolveItemMaking(item),
      price: Number(item.price) || 0,
      // The storefront prints this number with "incl. GST · making charges extra". The live
      // auto-price estimate already includes making + GST, so stamp which basis the published
      // price is on — otherwise the admin's Auto ₹ figure and the storefront's claim disagree.
      priceBasis: Number(item.price) > 0 ? (item.priceBasis === 'metal' ? 'metal' : 'metal_making_gst') : '',
      sku: item.sku || '',
      stockStatus: normalizeStockStatus(item.stockStatus),
      stockQty: normalizeStockQty(item.stockQty),
      featured: Boolean(item.featured),
      note: item.note || '',
      media: publishedMedia,
      createdAt: item.createdAt || new Date().toISOString(),
      // The catalogue contract requires every published piece to state whether it is a
      // demo sample. A real piece published from the desk is never a sample, so stamp the
      // flag explicitly instead of leaving it undefined (which broke the regression suite).
      sample: item.sample === true
    };
    const updatedList = [record, ...remote.items.filter((x) => x && x.id !== safeId)];
    const putPayload = {
      message: `Publish jewellery item: ${item.name}`,
      content: utf8ToBase64(`${JSON.stringify(updatedList, null, 2)}\n`),
      branch: CATALOG_REPO_BRANCH
    };
    if (remote.sha) putPayload.sha = remote.sha;
    await ghContentsRequest('PUT', CATALOG_MANIFEST_REPO_PATH, putPayload);
    setUploadProgress(true, 'Published live!', 100);
    logAudit('Published item live', `${record.name}${record.sku ? ` · ${record.sku}` : ''}${record.price ? ` · ${fmtINR(record.price)}` : ''}`);

    const previewMedia = publishedMedia.map((m, idx) => ({ ...m, _previewBlob: mediaBlobs[idx]?.blob || null }));
    state.admin.publishedItems = [
      { ...record, media: previewMedia },
      ...state.admin.publishedItems.filter((x) => x.id !== safeId)
    ];
    return record;
  }

  async function updatePublishedItemOnGitHub(updatedFields) {
    const { mediaAdd = [], mediaRemove = [], ...fields } = updatedFields;
    const uploaded = await uploadExtraMedia(fields.id, fields.name, mediaAdd);
    const mergeMedia = (list) => (mediaAdd.length || mediaRemove.length
      ? [...(Array.isArray(list) ? list : []).filter((m) => !mediaRemove.includes(m.src)), ...uploaded]
      : list);
    const remote = await fetchRemoteCatalogFromGitHub();
    let found = false;
    const updatedList = remote.items.map((x) => {
      if (!x || x.id !== updatedFields.id) return x;
      found = true;
      return {
        ...x,
        name: updatedFields.name,
        category: updatedFields.category,
        purity: updatedFields.purity,
        weight: updatedFields.weight,
        ...resolveItemMaking({
          makingType: updatedFields.makingType ?? x.makingType,
          makingPct: updatedFields.makingPct ?? x.makingPct,
          makingPerGram: updatedFields.makingPerGram ?? x.makingPerGram
        }),
        price: updatedFields.price,
        priceBasis: Number(updatedFields.price) > 0
          ? (updatedFields.priceBasis || x.priceBasis || 'metal_making_gst')
          : '',
        sku: updatedFields.sku,
        stockStatus: normalizeStockStatus(updatedFields.stockStatus ?? x.stockStatus),
        stockQty: normalizeStockQty(updatedFields.stockQty ?? x.stockQty),
        featured: updatedFields.featured !== undefined ? Boolean(updatedFields.featured) : Boolean(x.featured),
        note: updatedFields.note,
        media: mergeMedia(x.media || []).map(({ _previewBlob, ...m }) => m)
      };
    });
    if (!found) throw new Error('Item no longer exists on GitHub.');
    const putPayload = {
      message: `Update jewellery item: ${updatedFields.name}`,
      content: utf8ToBase64(`${JSON.stringify(updatedList, null, 2)}\n`),
      branch: CATALOG_REPO_BRANCH
    };
    if (remote.sha) putPayload.sha = remote.sha;
    await ghContentsRequest('PUT', CATALOG_MANIFEST_REPO_PATH, putPayload);

    state.admin.publishedItems = state.admin.publishedItems.map((x) => (
      x.id === updatedFields.id ? { ...x, ...fields, media: mergeMedia(x.media || []) } : x
    ));
  }

  async function repriceAllPublishedOnGitHub() {
    if (!state.prices) throw new Error('Waiting for live bullion rates before repricing.');
    const remote = await fetchRemoteCatalogFromGitHub();
    let count = 0;
    const updatedList = remote.items.map((x) => {
      if (!x || !(Number(x.weight) > 0)) return x;
      const making = resolveItemMaking(x);
      // Legacy %-pieces with no stored making kept the counter-default 10% on batch
      // reprice; a per-gram piece keeps its own ₹/g instead (0/g stays 0/g).
      const est = computeAutoItemPrice({
        category: x.category || 'Gold',
        purity: x.purity || '',
        weight: Number(x.weight),
        makingType: making.makingType,
        makingPct: making.makingType === 'pct' && !(making.makingPct > 0) ? 10 : making.makingPct,
        makingPerGram: making.makingPerGram,
        includeGst: true
      });
      if (!est) return x;
      count += 1;
      // Batch reprice always produces metal + making + GST; stamp that basis so the storefront
      // note ("incl. GST · making charges extra") stays truthful for these items too.
      return {
        ...x,
        price: est.grandTotal,
        makingPct: making.makingType === 'pct' && !(making.makingPct > 0) ? 10 : making.makingPct,
        makingType: making.makingType,
        makingPerGram: making.makingPerGram,
        priceBasis: 'metal_making_gst'
      };
    });
    if (!count) throw new Error('No weighted items found in published inventory to reprice.');
    const putPayload = {
      message: `Batch live reprice ${count} jewellery item(s)`,
      content: utf8ToBase64(`${JSON.stringify(updatedList, null, 2)}\n`),
      branch: CATALOG_REPO_BRANCH
    };
    if (remote.sha) putPayload.sha = remote.sha;
    await ghContentsRequest('PUT', CATALOG_MANIFEST_REPO_PATH, putPayload);
    state.admin.publishedItems = state.admin.publishedItems.map((x) => {
      const match = updatedList.find((u) => u && u.id === x.id);
      return match ? { ...x, price: match.price, makingPct: match.makingPct, makingType: match.makingType, makingPerGram: match.makingPerGram, priceBasis: match.priceBasis } : x;
    });
    return count;
  }

  async function deletePublishedItemFromGitHub(item) {
    const remote = await fetchRemoteCatalogFromGitHub();
    const target = remote.items.find((x) => x && x.id === item.id) || item;
    const updatedList = remote.items.filter((x) => x && x.id !== item.id);
    const putPayload = {
      message: `Remove jewellery item: ${item.name}`,
      content: utf8ToBase64(`${JSON.stringify(updatedList, null, 2)}\n`),
      branch: CATALOG_REPO_BRANCH
    };
    if (remote.sha) putPayload.sha = remote.sha;
    await ghContentsRequest('PUT', CATALOG_MANIFEST_REPO_PATH, putPayload);

    const mediaPaths = (target.media || [])
      .map((m) => sanitizeCatalogMediaUrl(m && m.src))
      .filter((s) => s.startsWith(CATALOG_MEDIA_PREFIX));
    for (const p of mediaPaths) {
      try {
        const meta = await ghContentsRequest('GET', `${p}?ref=${CATALOG_REPO_BRANCH}`);
        if (meta && meta.sha) {
          await ghContentsRequest('DELETE', p, {
            message: `Clean up media for removed item: ${item.name}`,
            sha: meta.sha,
            branch: CATALOG_REPO_BRANCH
          });
        }
      } catch { /* ignore cleanup failure */ }
    }
    state.admin.publishedItems = state.admin.publishedItems.filter((x) => x.id !== item.id);
  }

  // --- Making-charge controls (upload form `f-…` and edit dialog `edit-…`) ---
  // One numeric input whose meaning follows its type selector (% of metal value vs ₹ per
  // gram). Each type remembers its own last-entered number on the input's dataset, so
  // flipping the selector never silently reinterprets the same digits in the other unit
  // (10% must not become ₹10/g). `syncMakingControls` is idempotent: call it on bind,
  // on selector change, after opening the edit dialog, and after a form reset.
  function syncMakingControls(prefix) {
    const typeEl = $(`${prefix}-making-type`);
    const input = $(`${prefix}-making`);
    const label = $(`${prefix}-making-label`);
    if (!typeEl || !input) return;
    const type = normalizeMakingType(typeEl.value);
    const prev = input.dataset.activeType || '';
    if (prev !== type) {
      if (prev) input.dataset[prev === 'per_g' ? 'perGramVal' : 'pctVal'] = input.value;
      const stored = input.dataset[type === 'per_g' ? 'perGramVal' : 'pctVal'];
      if (stored !== undefined) input.value = stored;
      else input.value = type === 'pct' ? '10' : '';
    }
    input.dataset.activeType = type;
    if (label) label.textContent = type === 'per_g' ? 'Making (₹ per gram)' : 'Making (%)';
    input.max = type === 'per_g' ? '' : '100';
    input.step = type === 'per_g' ? '0.01' : '0.1';
    input.placeholder = type === 'per_g' ? 'e.g. 450' : '10';
    input.setAttribute('aria-label', type === 'per_g' ? 'Making charge in rupees per gram' : 'Making charge percent');
  }

  function setMakingControls(prefix, item = {}) {
    const typeEl = $(`${prefix}-making-type`);
    const input = $(`${prefix}-making`);
    if (!typeEl || !input) return;
    const m = resolveItemMaking(item);
    // Flipping back to % starts from the stored percent (or the 10% counter default when
    // the piece never carried one); flipping to ₹/g starts from the stored per-gram rate.
    input.dataset.pctVal = String(Number(item.makingPct) > 0 ? Number(item.makingPct) : 10);
    input.dataset.perGramVal = String(m.makingPerGram > 0 ? m.makingPerGram : '');
    delete input.dataset.activeType;
    typeEl.value = m.makingType;
    syncMakingControls(prefix);
    // A stored 0% is a deliberate "no making %" — show it rather than the fallback 10.
    if (m.makingType === 'pct' && !(Number(item.makingPct) > 0) && Number(item.makingPct) === 0) input.value = '0';
  }

  function resetMakingControls(prefix) {
    const input = $(`${prefix}-making`);
    if (input) {
      delete input.dataset.pctVal;
      delete input.dataset.perGramVal;
      delete input.dataset.activeType;
    }
    syncMakingControls(prefix);
  }

  function readMakingFromForm(prefix) {
    const type = normalizeMakingType($(`${prefix}-making-type`)?.value);
    const raw = Math.max(0, Number($(`${prefix}-making`)?.value) || 0);
    return resolveItemMaking(type === 'per_g'
      ? { makingType: 'per_g', makingPerGram: raw }
      : { makingType: 'pct', makingPct: raw });
  }

  function collectUploadForm() {
    const name = ($('f-name')?.value || '').trim();
    const rawPrice = ($('f-price')?.value || '').trim();
    const price = rawPrice === '' ? 0 : Number(rawPrice);
    if (!name) { showToast('Enter a jewellery name.', 'alert'); return null; }
    if (!Number.isFinite(price) || price < 0) { showToast('Enter a valid price or leave blank.', 'alert'); return null; }
    if (!state.admin.pendingFiles.length) { showToast('Select at least one photo or video.', 'alert'); return null; }
    return {
      id: `prod-${Date.now()}-${Math.random().toString(36).slice(2, 7)}`,
      name,
      category: $('f-category')?.value || 'Gold',
      purity: ($('f-purity')?.value || '').trim(),
      weight: Math.max(0, Number($('f-weight')?.value) || 0),
      ...readMakingFromForm('f'),
      price,
      priceBasis: price > 0 ? ($('f-price')?.dataset.basis === 'metal' ? 'metal' : 'metal_making_gst') : '',
      sku: ($('f-sku')?.value || '').trim(),
      stockStatus: normalizeStockStatus($('f-stock')?.value),
      stockQty: normalizeStockQty($('f-stock-qty')?.value),
      featured: Boolean($('f-featured')?.checked),
      note: ($('f-note')?.value || '').trim(),
      createdAt: new Date().toISOString()
    };
  }

  function updateAutoPriceHint() {
    const bar = $('f-autoprice-hint');
    const txt = $('f-autoprice-text');
    if (!bar || !txt) return;
    const w = Math.max(0, Number($('f-weight')?.value) || 0);
    if (!(w > 0) || !state.prices) {
      bar.classList.add('hidden');
      return;
    }
    const est = computeAutoItemPrice({
      category: $('f-category')?.value || 'Gold',
      purity: ($('f-purity')?.value || '').trim(),
      weight: w,
      ...readMakingFromForm('f'),
      includeGst: true
    });
    if (!est) {
      bar.classList.add('hidden');
      return;
    }
    bar.classList.remove('hidden');
    // Show both bases: ex-GST matches the Customer PWA's calculator, the total is what gets saved.
    txt.textContent = `Live ${est.metal} estimate (${w}g): Metal ${fmtINR(est.baseValue)} + Making (${est.makingLabel}) ${fmtINR(est.makingCharges)} = ${fmtINR(est.exGstTotal)} ex-GST · +${est.gstPct}% GST = ${fmtINR(est.grandTotal)} (tap "Auto ₹" to fill)`;
  }

  function revokeItemObjectUrls() {
    state.admin.objectUrls.forEach((u) => { try { URL.revokeObjectURL(u); } catch { /* ignore */ } });
    state.admin.objectUrls = [];
  }

  function revokeLightboxObjectUrls() {
    state.admin.lightboxObjectUrls.forEach((u) => { try { URL.revokeObjectURL(u); } catch { /* ignore */ } });
    state.admin.lightboxObjectUrls = [];
  }

  function resolveDisplayMedia(item, urlPool = state.admin.objectUrls) {
    return (Array.isArray(item.media) ? item.media : []).map((m) => {
      if (m && m._previewBlob instanceof Blob) {
        const u = URL.createObjectURL(m._previewBlob);
        urlPool.push(u);
        return { type: m.type === 'video' ? 'video' : 'image', src: u };
      }
      if (m && m.blob instanceof Blob) {
        const u = URL.createObjectURL(m.blob);
        urlPool.push(u);
        return { type: m.type === 'video' ? 'video' : 'image', src: u };
      }
      const src = toAdminMediaSrc(m && m.src);
      return src ? { type: m.type === 'video' ? 'video' : 'image', src } : null;
    }).filter(Boolean);
  }

  function renderCatalog() {
    const grid = $('catalog-grid');
    if (!grid) return;
    revokeItemObjectUrls();
    updateAdminKpis();
    renderInventoryHealth();

    const all = [
      ...state.admin.localItems.map((x) => ({ ...x, _source: 'local' })),
      ...state.admin.publishedItems.map((x) => ({ ...x, _source: 'published' }))
    ];
    const q = state.admin.search.trim().toLowerCase();
    const f = state.admin.filter;
    const filtered = all.filter((p) => {
      if (f === 'live' && p._source !== 'published') return false;
      if (f === 'draft' && p._source !== 'local') return false;
      if (f === 'featured' && !p.featured) return false;
      if (f === 'sold_out' && normalizeStockStatus(p.stockStatus) !== 'sold_out') return false;
      if ((f === 'Gold' || f === 'Silver' || f === 'Other') && String(p.category || 'Other') !== f) return false;
      if (!q) return true;
      return [p.name, p.category, p.purity, p.sku, p.note].some((v) => String(v || '').toLowerCase().includes(q));
    });

    const sortMode = state.admin.sort;
    filtered.sort((a, b) => {
      if (Boolean(b.featured) !== Boolean(a.featured)) return b.featured ? 1 : -1;
      if (sortMode === 'name') return String(a.name || '').localeCompare(String(b.name || ''), 'en');
      if (sortMode === 'price-asc' || sortMode === 'price-desc') {
        const pa = Number(a.price) || 0;
        const pb = Number(b.price) || 0;
        if (!pa && !pb) return 0;
        if (!pa) return 1;
        if (!pb) return -1;
        return sortMode === 'price-asc' ? pa - pb : pb - pa;
      }
      return (Date.parse(b.createdAt || '') || 0) - (Date.parse(a.createdAt || '') || 0);
    });

    const lbl = $('catalog-count-label');
    if (lbl) lbl.textContent = `Showing ${filtered.length} of ${all.length} item${all.length === 1 ? '' : 's'} (${state.admin.publishedItems.length} live · ${state.admin.localItems.length} local drafts)`;

    if (!filtered.length) {
      grid.innerHTML = `<div class="empty-state">${all.length ? 'No jewellery matches this filter.' : 'No jewellery items yet. Upload photos or videos in the Admin Upload Studio above.'}</div>`;
      return;
    }

    grid.innerHTML = filtered.map((item) => {
      const media = resolveDisplayMedia(item);
      const first = media[0];
      const isDraft = item._source === 'local';
      const stock = normalizeStockStatus(item.stockStatus);
      const isSoldOut = stock === 'sold_out';
      const isFeatured = Boolean(item.featured);
      const mediaHtml = first
        ? (first.type === 'video'
            ? `<video src="${escapeHtml(first.src)}" muted playsinline preload="metadata"></video>`
            : `<img src="${escapeHtml(first.src)}" alt="${escapeHtml(item.name)}" loading="lazy" />`)
        : '<div style="display:grid;place-items:center;height:100%;color:var(--text-dim);font-size:0.75rem;">No media</div>';

      const specs = [];
      if (item.purity) specs.push(`<span class="spec-tag">${escapeHtml(item.purity)}</span>`);
      if (Number(item.weight) > 0) specs.push(`<span class="spec-tag tabular">${Number(item.weight).toFixed(3)} g</span>`);
      if (itemMakingValue(item) > 0) specs.push(`<span class="spec-tag tabular">MC ${itemMakingLabel(item)}</span>`);
      if (item.sku) specs.push(`<span class="spec-tag mono">${escapeHtml(item.sku)}</span>`);
      if (stock === 'made_to_order') specs.push('<span class="pill pill-blue" style="padding:0.1rem 0.42rem;font-size:0.62rem;">Made to Order</span>');
      else if (isSoldOut) specs.push('<span class="pill pill-red" style="padding:0.1rem 0.42rem;font-size:0.62rem;">Sold Out</span>');
      if (isLowStockItem(item)) specs.push(`<span class="pill pill-gold" style="padding:0.1rem 0.42rem;font-size:0.62rem;">Low stock · ${normalizeStockQty(item.stockQty)} left</span>`);
      else if (stock === 'in_stock' && normalizeStockQty(item.stockQty) > LOW_STOCK_THRESHOLD) specs.push(`<span class="pill" style="padding:0.1rem 0.42rem;font-size:0.62rem;">${normalizeStockQty(item.stockQty)} in stock</span>`);

      // Render the stored ₹ exactly as the storefront does (formatShopPrice) and state the same
      // basis the customer card claims, so the admin never reads a price the customer cannot see.
      const priceNum = Number(item.price) || 0;
      const priceBasisNote = item.priceBasis === 'metal'
        ? 'metal value · GST/making extra'
        : (Number(item.weight) > 0 ? `${fmtINR(priceNum / Number(item.weight))}/g · making charges extra` : 'making charges extra');
      const priceHtml = priceNum > 0
        ? `${fmtINR(priceNum)} <span style="font-size:0.62rem;font-weight:500;color:var(--text-muted);display:block;">incl. GST · ${escapeHtml(priceBasisNote)}</span>`
        : 'Price on request';

      return `
        <article class="item-card${isSoldOut ? ' is-sold-out' : ''}${isFeatured ? ' is-featured' : ''}">
          <div class="item-media" data-open-lb="${escapeHtml(item.id)}" data-src-type="${item._source}">
            ${mediaHtml}
            <span class="item-badge-tl pill ${isDraft ? 'pill-gold' : 'pill-green'}">${isDraft ? 'Local Draft' : 'Live'}</span>
            ${isFeatured ? '<span class="item-badge-tr pill pill-featured">★ Pick</span>' : (media.length > 1 ? `<span class="item-badge-tr pill">${media.length} files</span>` : '')}
            <!-- Price/stock indicators -->
            ${(() => {
              const tags = [];
              // Show "gree" (green) when live metal prices have increased and item needs repricing
              if (state.prices && item.priceBasis === 'metal_making_gst' && item._source === 'published') {
                const w = Number(item.weight) > 0 ? Number(item.weight) : 0;
                const mk = resolveItemMaking(item);
                const est = computeAutoItemPrice({ category: item.category, purity: item.purity, weight: w, ...mk, makingPct: mk.makingType === 'pct' && !(mk.makingPct > 0) ? 10 : mk.makingPct, includeGst: true });
                if (est && est.grandTotal > item.price) {
                  tags.push('<span class="item-badge-tr pill pill-green" title="Price needs increase (gree)">+₹ gree</span>');
                } else if (est && est.grandTotal < item.price) {
                  tags.push('<span class="item-badge-tr pill pill-red" title="Price decrease (red godown)"><svg viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="22 11 12 2 2 11"></polyline></svg></span>');
                }
              }
              // Show "godown" (red warehouse) for low stock items
              if (isLowStockItem(item)) {
                tags.push('<span class="item-badge-tr pill pill-gold" title="Low stock in warehouse (godown)"><svg viewBox="0 0 24 24" width="12" height="12" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="3" y="3" width="18" height="18" rx="2" ry="2"/><path d="M8 14v.01"></path><path d="M12 14v.01"></path><path d="M16 14v.01"></path></svg></span>');
              }
              return tags.join('');
            })()}
          </div>
          <div class="item-body">
            <div class="item-cat">${escapeHtml(item.category || 'Gold')}</div>
            <div class="item-name">${escapeHtml(item.name)}</div>
            ${specs.length ? `<div class="item-specs">${specs.join('')}</div>` : ''}
            <div class="item-price tabular">${priceHtml}</div>
            ${item.note ? `<div class="item-note">${escapeHtml(item.note)}</div>` : ''}
            <div class="item-actions">
              <button type="button" class="btn btn-ghost btn-xs" data-edit-item="${escapeHtml(item.id)}" data-src-type="${item._source}">Edit</button>
              <button type="button" class="btn btn-ghost btn-xs" data-tag-item="${escapeHtml(item.id)}" data-src-type="${item._source}" title="Printable QR Price Tag">QR Tag</button>
              <button type="button" class="btn btn-ghost btn-xs" data-bill-item="${escapeHtml(item.id)}" data-src-type="${item._source}" title="Add to GST Bill Slip">+ Bill</button>
              ${isDraft ? `<button type="button" class="btn btn-green btn-xs" data-pub-draft="${escapeHtml(item.id)}">Publish Live</button>` : ''}
              <button type="button" class="btn btn-ghost btn-xs" data-wa-item="${escapeHtml(item.id)}" data-src-type="${item._source}">WhatsApp</button>
              <button type="button" class="btn btn-red btn-xs" style="margin-left:auto;" data-del-item="${escapeHtml(item.id)}" data-src-type="${item._source}">Delete</button>
            </div>
          </div>
        </article>
      `;
    }).join('');
  }

  function findItem(id, src) {
    const pool = src === 'local' ? state.admin.localItems : state.admin.publishedItems;
    return pool.find((x) => x.id === id) || null;
  }

  // --- Photos & videos of an existing item (edit dialog) ---
  function resetEditMedia(item) {
    (state.admin.editMedia?.added || []).forEach((f) => URL.revokeObjectURL(f.previewUrl));
    state.admin.editMedia = { existing: Array.isArray(item?.media) ? item.media.slice() : [], removed: new Set(), added: [] };
    renderEditMedia();
  }

  function renderEditMedia() {
    const box = $('edit-media-list');
    const edit = state.admin.editMedia;
    if (!box || !edit) return;
    const thumb = (type, src, attr) => `<div style="position:relative;width:4.5rem;height:4.5rem;border-radius:0.5rem;overflow:hidden;background:var(--surface-inset)">${type === 'video' ? `<video src="${escapeHtml(src)}" muted playsinline preload="metadata" style="width:100%;height:100%;object-fit:cover"></video><span style="position:absolute;left:3px;bottom:3px;padding:1px 4px;border-radius:4px;background:var(--surface-inset);color:var(--gold-label);border:1px solid var(--border-gold);font-size:9px;font-weight:700">▶</span>` : `<img src="${escapeHtml(src)}" alt="" style="width:100%;height:100%;object-fit:cover" />`}<button type="button" class="btn btn-ghost btn-xs" ${attr} aria-label="Remove this ${type === 'video' ? 'video' : 'photo'}" style="position:absolute;top:2px;right:2px;min-width:1.75rem;min-height:1.75rem">✕</button></div>`;
    const kept = edit.existing.map((m, i) => {
      if (edit.removed.has(i)) return '';
      const shown = resolveDisplayMedia({ media: [m] })[0];
      return shown ? thumb(shown.type, shown.src, `data-remove-existing="${i}"`) : '';
    });
    box.innerHTML = kept.concat(edit.added.map((f, i) => thumb(f.type, f.previewUrl, `data-remove-added="${i}"`))).join('');
  }

  function addEditMediaFiles(fileList) {
    const edit = state.admin.editMedia;
    if (!edit) return;
    for (const file of Array.from(fileList || [])) {
      if (edit.existing.length - edit.removed.size + edit.added.length >= MAX_MEDIA_PER_ITEM) {
        showToast(`Maximum ${MAX_MEDIA_PER_ITEM} photos/videos per jewellery item.`, 'alert');
        break;
      }
      const info = classifyMediaFile(file);
      if (!info) { showToast(`Unsupported file "${file.name}". Use JPG, PNG, WebP, GIF, MP4, WebM, or MOV.`, 'alert'); continue; }
      if (file.size > (info.type === 'image' ? MAX_IMAGE_BYTES : MAX_VIDEO_LOCAL_BYTES)) { showToast(`"${file.name}" is too large.`, 'alert'); continue; }
      edit.added.push({ file, type: info.type, mime: info.mime, previewUrl: URL.createObjectURL(file) });
    }
    renderEditMedia();
  }

  function removeEditMedia(event) {
    const btn = event.target.closest('[data-remove-existing],[data-remove-added]');
    const edit = state.admin.editMedia;
    if (!btn || !edit) return;
    if (btn.dataset.removeExisting !== undefined) edit.removed.add(Number(btn.dataset.removeExisting));
    else URL.revokeObjectURL(edit.added.splice(Number(btn.dataset.removeAdded), 1)[0].previewUrl);
    renderEditMedia();
  }

  function collectEditMedia() {
    const edit = state.admin.editMedia || { existing: [], removed: new Set(), added: [] };
    return {
      kept: edit.existing.filter((m, i) => !edit.removed.has(i)),
      mediaRemove: edit.existing.filter((m, i) => edit.removed.has(i)).map((m) => m.src).filter(Boolean),
      mediaAdd: edit.added.map((f) => ({ type: f.type, mime: f.mime, name: f.file.name, blob: f.file }))
    };
  }

  async function uploadExtraMedia(id, name, entries) {
    const safeId = String(id || '').replace(/[^a-zA-Z0-9_-]/g, '').replace(/^[^a-zA-Z0-9]+/, '') || 'prod';
    const stamp = Date.now();
    const uploaded = [];
    for (let i = 0; i < entries.length; i++) {
      const entry = entries[i];
      const isVideo = entry.type === 'video';
      if (isVideo && entry.blob.size > MAX_VIDEO_PUBLISH_BYTES) throw new Error(`Video "${entry.name}" exceeds the 20 MB website publish limit.`);
      let blob = entry.blob;
      let mime = entry.mime || blob.type;
      let ext = mediaExtFromFile({ type: mime });
      if (!isVideo) ({ blob, mime, ext } = await optimizeImageForPublish(blob, mime));
      const src = `${CATALOG_MEDIA_PREFIX}${safeId}-${stamp}-${i}.${ext}`;
      await ghContentsRequest('PUT', src, { message: `Add jewellery media for ${name}`, content: await blobToBase64(blob), branch: CATALOG_REPO_BRANCH });
      uploaded.push({ type: isVideo ? 'video' : 'image', src, mime, _previewBlob: entry.blob });
    }
    return uploaded;
  }

  function openEditModal(id, src) {
    const item = findItem(id, src);
    if (!item) return;
    $('edit-id').value = item.id;
    $('edit-source').value = src;
    $('edit-name').value = item.name || '';
    $('edit-category').value = item.category || 'Gold';
    $('edit-purity').value = item.purity || '';
    $('edit-weight').value = item.weight || '';
    setMakingControls('edit', item);
    const editPriceEl = $('edit-price');
    if (editPriceEl) {
      editPriceEl.value = item.price || '';
      editPriceEl.dataset.basis = item.priceBasis || '';
    }
    $('edit-sku').value = item.sku || '';
    $('edit-stock').value = normalizeStockStatus(item.stockStatus);
    const editQtyEl = $('edit-stock-qty');
    if (editQtyEl) editQtyEl.value = normalizeStockQty(item.stockQty) || '';
    $('edit-featured').checked = Boolean(item.featured);
    $('edit-note').value = item.note || '';
    $('edit-modal-sub').textContent = src === 'local' ? 'Updates this local draft in IndexedDB.' : 'Publishes updated details straight to catalog/products.json on GitHub.';
    resetEditMedia(item);
    openDialog('edit-modal');
  }

  function openLightbox(id, src) {
    const item = findItem(id, src);
    if (!item) return;
    revokeLightboxObjectUrls();
    const media = resolveDisplayMedia(item, state.admin.lightboxObjectUrls);
    if (!media.length) return;
    state.admin.lightboxItem = { item, media };
    state.admin.lightboxIdx = 0;
    renderLightbox();
    openDialog('lightbox-modal');
  }

  function renderLightbox() {
    const ctx = state.admin.lightboxItem;
    if (!ctx) return;
    const cur = ctx.media[state.admin.lightboxIdx] || ctx.media[0];
    $('lb-title').textContent = ctx.item.name;
    $('lb-meta').textContent = [ctx.item.category, ctx.item.purity, ctx.item.weight ? `${ctx.item.weight}g` : '', ctx.item.price ? fmtINR(ctx.item.price) : 'Price on request'].filter(Boolean).join(' · ');
    $('lb-stage').innerHTML = cur.type === 'video'
      ? `<video src="${escapeHtml(cur.src)}" controls playsinline autoplay></video>`
      : `<img src="${escapeHtml(cur.src)}" alt="${escapeHtml(ctx.item.name)}" />`;
    const nav = $('lb-nav');
    if (nav) {
      nav.classList.toggle('hidden', ctx.media.length <= 1);
      $('lb-counter').textContent = `${state.admin.lightboxIdx + 1} / ${ctx.media.length}`;
    }
  }

  // =========================================================================
  // EXCHANGE COMPARISON & MARKET ACCURACY RENDERERS
  // =========================================================================
  function renderExchangeComparison() {
    const body = $('ex-body');
    if (!body) return;
    const empty = $('ex-empty');
    if (!state.prices) {
      body.innerHTML = '';
      empty?.classList.remove('hidden');
      return;
    }
    empty?.classList.add('hidden');
    const rows = computeExchangeRows();
    const q = state.exchanges.search.trim().toLowerCase();
    const filtered = q
      ? rows.filter((r) => `${r.name} ${r.city || ''} ${r.state || ''} ${r.country}`.toLowerCase().includes(q))
      : rows;

    let cheaper = 0;
    let pricier = 0;
    for (const r of filtered) {
      if (r.isShop) continue;
      if (r.diffAmt < -1) cheaper += 1;
      else if (r.diffAmt > 1) pricier += 1;
    }
    $('ex-stat-total').textContent = `Markets: ${Math.max(0, filtered.length - 1)} of ${EXCHANGE_MARKETS.length - 1}`;
    $('ex-stat-cheaper').textContent = `Cheaper than us: ${cheaper}`;
    $('ex-stat-pricier').textContent = `Pricier than us: ${pricier}`;
    $('ex-updated').textContent = `Live · ${fmtTime(new Date())} IST`;

    body.innerHTML = filtered.map((r) => {
      const atPar = !r.isShop && Math.abs(r.diffAmt) < 1;
      const cls = r.isShop || atPar ? 'diff-zero' : r.diffAmt > 0 ? 'diff-up' : 'diff-down';
      const sign = r.diffAmt > 0 ? '+' : r.diffAmt < 0 ? '−' : '';
      const diffTxt = r.isShop ? 'Reference' : atPar ? '±0.00%' : `${sign}${Math.abs(r.diffPct).toFixed(2)}%`;
      const unitLabel = r.quoteMetal === 'gold' ? '/g' : '/kg';
      const sym = r.currency === 'INR' ? '₹' : `${r.currency} `;
      return `
        <tr class="${r.isShop ? 'row-ref' : ''}">
          <td>
            <div style="font-weight:700;color:var(--gold-cream);">${escapeHtml(r.name)}</div>
            <div style="font-size:0.68rem;color:var(--text-muted);">${escapeHtml([r.city, r.country].filter(Boolean).join(' · '))}</div>
          </td>
          <td class="tabular">
            <div style="font-weight:700;">${fmtINR(r.theirInr)}</div>
            <div style="font-size:0.68rem;color:var(--text-muted);">${sym}${Number(r.local).toLocaleString('en-IN', { minimumFractionDigits: 2, maximumFractionDigits: 2 })}${unitLabel}</div>
          </td>
          <td style="text-align:right;" class="tabular">
            <div class="${cls}">${diffTxt}</div>
            <div style="font-size:0.68rem;color:var(--text-muted);">${r.isShop ? 'Your shop price' : atPar ? 'At par' : `${sign}${fmtINR(Math.abs(r.diffAmt))}`}</div>
          </td>
        </tr>
      `;
    }).join('');
  }

  async function fetchMarketAccuracy(isManual = false) {
    const ma = state.accuracy;
    if (ma.loading || !state.prices) return;
    ma.loading = true;
    try {
      const metal = ma.metal === 'silver' ? 'silver' : 'gold';
      const shopBase = metal === 'gold' ? state.prices.gold999ExGst : state.prices.silver999ExGst;
      const usdInr = state.live.usdInr || state.prices.usdInr;
      ma.shopBase = shopBase;

      const metalFeeds = ACCURACY_LIVE_FEEDS.filter((f) => f.metal === metal);
      const results = await Promise.all(metalFeeds.map(async (f) => {
        try {
          const json = await fetchWithTimeout(f.url, 6000);
          const usdPrice = f.parse(json);
          if (spotInBand(usdPrice, metal)) {
            const perGram = usdPrice / TROY_OZ_TO_GRAMS;
            const theirInr = (metal === 'gold' ? perGram * usdInr * 10 : perGram * 1000 * usdInr) * importDutyMultiplier(metal);
            return { ...f, type: 'live', valid: true, theirInr, local: usdPrice, localUnit: '/oz', usdPrice };
          }
        } catch { /* failed feed */ }
        return { ...f, type: 'live', valid: false, theirInr: null, local: NaN, localUnit: '/oz', usdPrice: NaN };
      }));

      for (const m of EXCHANGE_MARKETS) {
        if (m.isShop) continue;
        if (m.metal !== metal && m.metal !== 'both') continue;
        const theirInr = shopBase * (1 + m.basisPct / 100);
        results.push({
          id: `ind-${m.id}`, name: m.name, city: m.city, country: m.country, currency: 'INR',
          type: 'indicative', valid: true, theirInr,
          local: metal === 'gold' ? theirInr / 10 : theirInr / 1000,
          localUnit: '/g',
          usdPrice: NaN
        });
      }

      results.sort((a, b) => (Number.isFinite(b.theirInr) ? b.theirInr : -Infinity) - (Number.isFinite(a.theirInr) ? a.theirInr : -Infinity));
      const liveUsd = results.filter((r) => r.valid && r.type === 'live').map((r) => r.usdPrice);
      const consensusUsd = median(liveUsd);
      const consensusInr = consensusUsd
        ? (consensusUsd / TROY_OZ_TO_GRAMS) * (metal === 'gold' ? 10 : 1000) * usdInr * importDutyMultiplier(metal)
        : null;

      ma.feeds = results;
      ma.consensusUsd = consensusUsd;
      ma.consensus = consensusInr;
      ma.liveCount = liveUsd.length;
      ma.variancePct = consensusInr && shopBase > 0 ? ((shopBase - consensusInr) / consensusInr) * 100 : 0;
      ma.lastFetch = new Date();
      if (isManual) showToast(`Audited ${ma.liveCount} live feeds across ${results.length} markets.`, 'success');
    } finally {
      ma.loading = false;
    }
  }

  function renderMarketAccuracy() {
    const ma = state.accuracy;
    const list = $('acc-list');
    const empty = $('acc-empty');
    if (!list) return;
    renderStatutoryNotice();

    const metal = ma.metal === 'silver' ? 'silver' : 'gold';
    if ($('acc-stat-unit')) $('acc-stat-unit').textContent = metal === 'gold' ? 'Per 10g' : 'Per 1 kg';

    if (!state.prices || !ma.feeds.length) {
      list.innerHTML = '';
      empty?.classList.remove('hidden');
      return;
    }
    empty?.classList.add('hidden');
    $('acc-stat-shop').textContent = fmtINR(ma.shopBase);
    $('acc-stat-consensus').textContent = ma.consensus ? fmtINR(ma.consensus) : '—';
    const vTxt = `${ma.variancePct >= 0 ? '+' : ''}${ma.variancePct.toFixed(2)}%`;
    $('acc-stat-variance').textContent = vTxt;
    $('acc-stat-live').textContent = `${ma.liveCount} live · ${ma.feeds.length} total`;
    $('acc-updated').textContent = ma.lastFetch ? `${fmtTime(ma.lastFetch)} IST` : '—';
    $('kpi-variance').textContent = vTxt;
    $('kpi-variance-sub').textContent = `${metal.toUpperCase()} · ${ma.liveCount} live feeds`;

    list.innerHTML = ma.feeds.map((r) => {
      const ok = r.valid && Number.isFinite(r.theirInr);
      const pct = ok && ma.shopBase > 0 ? ((r.theirInr - ma.shopBase) / ma.shopBase) * 100 : 0;
      const pillCls = !ok ? 'pill-red' : r.type === 'live' ? 'pill-green' : '';
      const pillTxt = !ok ? 'Failed' : r.type === 'live' ? 'Live' : 'Indicative';
      const diffCls = !ok ? '' : pct > 0 ? 'diff-up' : pct < 0 ? 'diff-down' : 'diff-zero';
      return `
        <div class="acc-row ${!ok ? 'is-failed' : r.type === 'live' ? 'is-live' : ''}">
          <div>
            <div style="font-size:0.8rem;font-weight:700;color:var(--gold-cream);">${escapeHtml(r.name)}</div>
            <div style="display:flex;align-items:center;gap:0.4rem;margin-top:0.15rem;font-size:0.68rem;color:var(--text-muted);">
              <span>${escapeHtml([r.city, r.country].filter(Boolean).join(' · '))}</span>
              <span class="pill ${pillCls}" style="padding:0.06rem 0.42rem;font-size:0.6rem;">${pillTxt}</span>
            </div>
          </div>
          <div class="tabular" style="font-size:0.8rem;font-weight:700;">
            ${ok ? fmtINR(r.theirInr) : '—'}
            <div style="font-size:0.66rem;font-weight:500;color:var(--text-muted);">${ok ? `${r.currency === 'INR' ? '₹' : '$'} ${Number(r.local).toLocaleString('en-IN', { maximumFractionDigits: 2 })}${r.localUnit}` : 'Unreachable'}</div>
          </div>
          <div class="tabular ${diffCls}" style="font-size:0.8rem;">${ok ? `${pct >= 0 ? '+' : ''}${pct.toFixed(2)}%` : '—'}</div>
        </div>
      `;
    }).join('');
  }

  // AUDIT-ONLY parity check. This used to apply an admin-only spot calibration ("nudge") that was
  // never published to the customer PWA, so the two desks could disagree by that percentage
  // forever. Any real variance must now be fixed at the source (live feed / statutory rates);
  // the desk simply reports it against the same numbers customers see.
  function auditPriceParity() {
    const ma = state.accuracy;
    if (!ma.consensus || !state.prices) {
      showToast('Run "Audit Feeds" first to compute live consensus.', 'alert');
      return null;
    }
    const metal = ma.metal === 'silver' ? 'silver' : 'gold';
    const shopBase = metal === 'gold' ? state.prices.gold999ExGst : state.prices.silver999ExGst;
    const variancePct = ma.consensus > 0 ? ((shopBase - ma.consensus) / ma.consensus) * 100 : 0;
    ma.shopBase = shopBase;
    ma.variancePct = variancePct;
    renderMarketAccuracy();
    return { metal, shopBase, consensus: ma.consensus, variancePct };
  }

  // =========================================================================
  // COUNTER CALCULATORS
  // =========================================================================
  function updateCalculators() {
    if (!state.prices) return;
    const q = computeQuoteMath({
      metal: $('calc-metal')?.value || '22K',
      weight: $('calc-weight')?.value,
      unit: $('calc-unit')?.value || 'g',
      makingVal: $('calc-making')?.value,
      makingType: $('calc-making-type')?.value || 'pct',
      includeGst: Boolean($('calc-gst')?.checked)
    });
    if (q) {
      $('q-base').textContent = fmtINR(q.baseValue);
      $('q-making-lbl').textContent = q.makingLabel;
      $('q-making').textContent = fmtINR(q.makingCharges);
      $('q-gst').textContent = fmtINR(q.gstAmount);
      $('q-total').textContent = fmtINR(q.grandTotal);
    }

    const ex = computeOldExchangeMath({
      metal: state.exCalcMetal,
      purity: $('excalc-purity')?.value,
      weight: $('excalc-weight')?.value,
      stone: $('excalc-stone')?.value,
      hallmarked: Boolean($('excalc-hallmark')?.checked),
      newBill: $('excalc-newbill')?.value
    });
    if (ex) {
      $('exq-netg').textContent = `${ex.netGrams.toFixed(2)} g`;
      $('exq-gross').textContent = fmtINR(ex.grossValue);
      $('exq-ded-pct').textContent = `${ex.deductPct}%`;
      $('exq-ded').textContent = fmtINR(ex.deductAmount);
      $('exq-net').textContent = fmtINR(ex.netValue);
      const bRow = $('exq-balance-row');
      if (bRow) {
        bRow.classList.toggle('hidden', !ex.hasBill);
        if (ex.hasBill) {
          $('exq-balance').textContent = ex.balance >= 0
            ? `Pay ${fmtINR(ex.balance)}`
            : `Refund ${fmtINR(Math.abs(ex.balance))}`;
        }
      }
    }
  }

  // =========================================================================
  // ADMIN SUITE: GST BILL SLIP, ORDER BOOK, QR PRICE TAG & EXPORTS
  // =========================================================================
  function nextBillNumber(bump = false) {
    const year = todayIstIso().slice(0, 4);
    let seq = Math.max(1, Number(lsGet(STORAGE_KEYS.billSeq, '1')) || 1);
    if (bump) {
      seq += 1;
      lsSet(STORAGE_KEYS.billSeq, String(seq));
    }
    return `SJ-${year}-${String(seq).padStart(3, '0')}`;
  }

  function populateBillCatalogPicker() {
    const sel = $('bill-pick-catalog');
    if (!sel) return;
    const all = [
      ...state.admin.publishedItems.map((x) => ({ ...x, _src: 'Live' })),
      ...state.admin.localItems.map((x) => ({ ...x, _src: 'Draft' }))
    ];
    sel.innerHTML = '<option value="">+ Pick from Catalogue…</option>' + all.map((p) => (
      `<option value="${escapeHtml(p.id)}">${escapeHtml(p.name)} (${escapeHtml(p.purity || p.category || 'Gold')}${Number(p.weight) > 0 ? ` · ${Number(p.weight).toFixed(2)}g` : ''})</option>`
    )).join('');
  }

  function syncBillMetaFromInputs() {
    if ($('bill-doc-type')) state.bill.docType = $('bill-doc-type').value || 'GST Estimate';
    if ($('bill-number')) {
      if (!$('bill-number').value.trim()) $('bill-number').value = state.bill.billNo || nextBillNumber(false);
      state.bill.billNo = $('bill-number').value.trim();
    }
    if ($('bill-cust-name')) state.bill.customerName = $('bill-cust-name').value.trim();
    if ($('bill-cust-phone')) state.bill.customerPhone = $('bill-cust-phone').value.trim();
    if ($('bill-old-exchange')) state.bill.oldExchange = Math.max(0, Number($('bill-old-exchange').value) || 0);
    if ($('bill-discount')) state.bill.discount = Math.max(0, Number($('bill-discount').value) || 0);
    if ($('bill-advance')) state.bill.advance = Math.max(0, Number($('bill-advance').value) || 0);
    if ($('bill-notes')) state.bill.notes = $('bill-notes').value.trim();
    if ($('bill-include-gst')) state.bill.includeGst = Boolean($('bill-include-gst').checked);
  }

  // Showroom line for a printed bill: street, locality, region and PIN all come from
  // shop-config.js so a counter slip can never drift onto a street the shop has left.
  function billShopLine() {
    if (!SHOP_PROFILE) return 'Cuttack Showroom, Odisha';
    const a = SHOP_PROFILE.address || {};
    const cityLine = [a.locality, a.region].filter(Boolean).join(', ');
    return [a.street, cityLine].filter(Boolean).join(', ') || 'Cuttack Showroom, Odisha';
  }

  function renderBillSlipHtml(billDraft, totals) {
    const docType = escapeHtml(billDraft.docType || 'GST Estimate');
    const billNo = escapeHtml(billDraft.billNo || nextBillNumber(false));
    const cust = escapeHtml(billDraft.customerName || 'Walk-in Customer');
    const phone = escapeHtml(billDraft.customerPhone || '');
    const dateStr = escapeHtml(todayIstIso());

    const rowsHtml = totals.lines.length
      ? totals.lines.map((ln, idx) => `
          <tr>
            <td>${idx + 1}. <strong>${escapeHtml(ln.desc)}</strong><br/><span style="font-size:0.68rem;color:#555;">${escapeHtml(ln.metal)}${ln.huid ? ` · HUID: ${escapeHtml(ln.huid)}` : ''} · @${fmtINR(ln.ratePerGram)}/g</span></td>
            <td style="text-align:right;">${ln.weight.toFixed(3)}g</td>
            <td style="text-align:right;">${fmtINR(ln.metalValue)}</td>
            <td style="text-align:right;">${fmtINR(ln.makingCharges)}<br/><span style="font-size:0.64rem;color:#666;">(${escapeHtml(ln.makingLabel)})</span></td>
            <td style="text-align:right;font-weight:700;">${fmtINR(ln.taxable)}</td>
          </tr>
        `).join('')
      : '<tr><td colspan="5" style="text-align:center;color:#666;padding:0.9rem;">Add a jewellery item on the left to preview itemised slip</td></tr>';

    return `
      <div class="bill-head">
        <div>
          <h4>SATYANARAYAN JEWELLERS</h4>
          <div class="bill-meta">${escapeHtml(billShopLine())} · BIS Hallmarked</div>
          <div class="bill-meta">GSTIN: <strong>${SHOP_GSTIN}</strong></div>
        </div>
        <div class="bill-meta" style="text-align:right;">
          <div><strong>${docType}</strong></div>
          <div>No: <strong>${billNo}</strong></div>
          <div>Date: ${dateStr}</div>
        </div>
      </div>
      <div style="font-size:0.75rem;margin-bottom:0.55rem;display:flex;justify-content:space-between;gap:0.5rem;flex-wrap:wrap;">
        <span>Customer: <strong>${cust}</strong>${phone ? ` · ${phone}` : ''}</span>
        <span>Total Net Wt: <strong>${totals.totalWeight.toFixed(3)} g</strong></span>
      </div>
      <table>
        <thead>
          <tr>
            <th>Item &amp; Purity</th>
            <th style="text-align:right;">Net Wt</th>
            <th style="text-align:right;">Metal ₹</th>
            <th style="text-align:right;">Making</th>
            <th style="text-align:right;">Taxable</th>
          </tr>
        </thead>
        <tbody>${rowsHtml}</tbody>
      </table>
      <div class="bill-totals">
        <div class="bill-row"><span>Metal + Making Subtotal</span><strong>${fmtINR(totals.metalSubtotal + totals.makingSubtotal)}</strong></div>
        ${totals.discount > 0 ? `<div class="bill-row"><span>Less Special Discount</span><strong>-${fmtINR(totals.discount)}</strong></div>` : ''}
        <div class="bill-row"><span>Taxable Value</span><strong>${fmtINR(totals.taxableValue)}</strong></div>
        ${totals.gstTotal > 0 ? `<div class="bill-row"><span>CGST + SGST (${fmtINR(totals.cgst)} + ${fmtINR(totals.sgst)})</span><strong>+${fmtINR(totals.gstTotal)}</strong></div>` : '<div class="bill-row"><span>GST</span><strong>Excluded (Estimate)</strong></div>'}
        <div class="bill-row"><span><strong>Gross Total</strong></span><strong>${fmtINR(totals.grossTotal)}</strong></div>
        ${totals.oldExchange > 0 ? `<div class="bill-row"><span>Less Old Gold/Silver Exchange</span><strong>-${fmtINR(totals.oldExchange)}</strong></div>` : ''}
        ${totals.advance > 0 ? `<div class="bill-row"><span>Less Advance Paid</span><strong>-${fmtINR(totals.advance)}</strong></div>` : ''}
        <div class="bill-row is-grand"><span>${totals.netPayable >= 0 ? 'Net Balance Payable' : 'Net Refund Due'}</span><span>${fmtINR(Math.abs(totals.netPayable))}</span></div>
      </div>
      ${billDraft.notes ? `<div style="margin-top:0.55rem;font-size:0.7rem;color:#444;">Remark: ${escapeHtml(billDraft.notes)}</div>` : ''}
      <div style="margin-top:0.65rem;padding-top:0.45rem;border-top:1px dashed #ccc;font-size:0.65rem;color:#666;display:flex;justify-content:space-between;">
        <span>Subject to Cuttack jurisdiction · E.&amp;O.E.</span>
        <span>Authorised Signatory</span>
      </div>
    `;
  }

  function renderPriceDeckHtml(prices = state.prices, cityId = state.cityId, overrideStatutory = null) {
    if (!prices) return '';
    const city = CITIES[cityId] || CITIES.cuttack;
    const gStat = statutoryRatesFor('gold', overrideStatutory);
    const sStat = statutoryRatesFor('silver', overrideStatutory);
    const dateStr = todayIstIso();
    const timeStr = state.live.lastSync ? fmtTime(state.live.lastSync) : fmtTime(new Date());
    const statLabel = `${gStat.importDutyPct}% Duty + ${gStat.gstPct}% GST (Au) / ${sStat.importDutyPct}% Duty + ${sStat.gstPct}% GST (Ag)`;
    const spreadLabel = `Cuttack Board: Ask Au +${gStat.retailPremiumPct}% Ag +${sStat.retailPremiumPct}% · Bid 0%`;

    return `
      <div class="price-deck-paper" style="max-width: 210mm; margin: 0 auto; padding: 1rem; font-family: var(--font-sans);">
        <!-- Header -->
        <div class="deck-header" style="text-align: center; border-bottom: 2px solid var(--border-gold); padding-bottom: 0.75rem; margin-bottom: 0.75rem;">
          <div style="display: flex; align-items: center; justify-content: center; gap: 0.75rem; margin-bottom: 0.25rem;">
            <div class="w-10 h-10 rounded-xl bg-amber-500/15 border border-amber-400/35 flex items-center justify-center shrink-0" aria-hidden="true">
              <svg viewBox="0 0 36 36" class="w-8 h-8" fill="none" xmlns="http://www.w3.org/2000/svg">
                <defs>
                  <linearGradient id="gOut_inr" x1="4" y1="8" x2="32" y2="29" gradientUnits="userSpaceOnUse">
                    <stop offset="0%" stop-color="#FEF08A"/>
                    <stop offset="50%" stop-color="#F59E0B"/>
                    <stop offset="100%" stop-color="#92400E"/>
                  </linearGradient>
                  <linearGradient id="gFace_inr" x1="8" y1="9" x2="28" y2="27" gradientUnits="userSpaceOnUse">
                    <stop offset="0%" stop-color="#FEF9C3"/>
                    <stop offset="45%" stop-color="#FBBF24"/>
                    <stop offset="100%" stop-color="#D97706"/>
                  </linearGradient>
                </defs>
                <path d="M13.2 8.2C13.4 7.5 14 7 14.7 7H21.3C22 7 22.6 7.5 22.8 8.2L25.1 15.8C25.3 16.5 24.8 17.2 24 17.2H12C11.2 17.2 10.7 16.5 10.9 15.8L13.2 8.2Z" fill="url(#gOut_inr)"/>
                <path d="M14.7 9.2H21.3L22.9 15.1H13.1L14.7 9.2Z" fill="url(#gFace_inr)"/>
                <path d="M15.1 9.9H20.9" stroke="#FEFCE8" stroke-width="0.9" stroke-linecap="round" opacity="0.9"/>
                <path d="M4.8 20.2C5 19.5 5.6 19 6.3 19H12.9C13.6 19 14.2 19.5 14.4 20.2L16.7 27.8C16.9 28.5 16.4 29.2 15.6 29.2H3.6C2.8 29.2 2.3 28.5 2.5 27.8L4.8 20.2Z" fill="url(#gOut_inr)"/>
                <path d="M6.3 21.2H12.9L14.5 27.1H4.7L6.3 21.2Z" fill="url(#gFace_inr)"/>
                <path d="M6.7 21.9H12.5" stroke="#FEFCE8" stroke-width="0.9" stroke-linecap="round" opacity="0.9"/>
                <path d="M21.6 20.2C21.8 19.5 22.4 19 23.1 19H29.7C30.4 19 31 19.5 31.2 20.2L33.5 27.8C33.7 28.5 33.2 29.2 32.4 29.2H20.4C19.6 29.2 19.1 28.5 19.3 27.8L21.6 20.2Z" fill="url(#gOut_inr)"/>
                <path d="M23.1 21.2H29.7L31.3 27.1H21.5L23.1 21.2Z" fill="url(#gFace_inr)"/>
                <path d="M23.5 21.9H29.3" stroke="#FEFCE8" stroke-width="0.9" stroke-linecap="round" opacity="0.9"/>
              </svg>
            </div>
            <div style="text-align: left;">
              <h1 style="margin: 0; font-size: 1.5rem; font-weight: 700; font-family: var(--font-display); color: var(--gold-cream);">Satyanarayan Jewellers</h1>
              <p style="margin: 0.15rem 0 0; font-size: 0.75rem; color: var(--text-muted);">Cuttack · Odisha · GSTIN: ${SHOP_GSTIN}</p>
            </div>
          </div>
          <p style="margin: 0; font-size: 0.7rem; color: var(--text-dim);">${city.name}, ${city.state} · ${dateStr} · ${timeStr} IST</p>
        </div>

        <!-- Statutory Info Bar -->
        <div class="deck-statutory" style="display: flex; flex-wrap: wrap; justify-content: center; gap: 0.5rem; font-size: 0.65rem; color: var(--text-muted); margin-bottom: 0.75rem; padding: 0.5rem; background: var(--surface-inset); border-radius: 0.5rem; border: 1px solid var(--border-soft);">
          <span>${statLabel}</span>
          <span>${spreadLabel}</span>
          <span>Source: ${state.live.goldSource || 'Live feeds'} · FX: ${state.live.fxSource || 'reference'}</span>
        </div>

        <!-- Gold Rates Table -->
        <div class="deck-section" style="margin-bottom: 1rem;">
          <h2 style="margin: 0 0 0.5rem; font-size: 0.85rem; font-weight: 700; color: var(--gold-cream); text-transform: uppercase; letter-spacing: 0.08em;">Gold Rates — Per 10 Grams</h2>
          <table style="width: 100%; border-collapse: collapse; font-size: 0.7rem;">
            <thead>
              <tr style="background: var(--surface-2); border-bottom: 1px solid var(--border-gold);">
                <th style="padding: 0.4rem 0.3rem; text-align: left; font-weight: 600; color: var(--text);">Purity</th>
                <th style="padding: 0.4rem 0.3rem; text-align: right; font-weight: 600; color: var(--text);">Ask (Sell) ex-GST</th>
                <th style="padding: 0.4rem 0.3rem; text-align: right; font-weight: 600; color: var(--text);">Ask incl. ${gStat.gstPct}% GST</th>
                <th style="padding: 0.4rem 0.3rem; text-align: right; font-weight: 600; color: var(--text);">Bid (Buy) ex-GST</th>
                <th style="padding: 0.4rem 0.3rem; text-align: right; font-weight: 600; color: var(--text);">Bid incl. ${gStat.gstPct}% GST</th>
                <th style="padding: 0.4rem 0.3rem; text-align: right; font-weight: 600; color: var(--text);">Per Gram (Ask)</th>
              </tr>
            </thead>
            <tbody>
              <tr style="border-bottom: 1px solid var(--border-soft);">
                <td style="padding: 0.35rem 0.3rem; font-weight: 600; color: var(--gold-cream);">999 (24K)</td>
                <td style="padding: 0.35rem 0.3rem; text-align: right; font-family: var(--font-mono);">${fmtINR(prices.gold999ExGst)}</td>
                <td style="padding: 0.35rem 0.3rem; text-align: right; font-family: var(--font-mono);">${fmtINR(prices.gold999)}</td>
                <td style="padding: 0.35rem 0.3rem; text-align: right; font-family: var(--font-mono);">${fmtINR(prices.gold999BidExGst)}</td>
                <td style="padding: 0.35rem 0.3rem; text-align: right; font-family: var(--font-mono);">${fmtINR(prices.gold999Bid)}</td>
                <td style="padding: 0.35rem 0.3rem; text-align: right; font-family: var(--font-mono);">${fmtINR(prices.gold999Gram, 2)}</td>
              </tr>
              <tr style="border-bottom: 1px solid var(--border-soft);">
                <td style="padding: 0.35rem 0.3rem; font-weight: 600; color: var(--gold-cream);">995 Fine</td>
                <td style="padding: 0.35rem 0.3rem; text-align: right; font-family: var(--font-mono);">${fmtINR(prices.gold995ExGst)}</td>
                <td style="padding: 0.35rem 0.3rem; text-align: right; font-family: var(--font-mono);">${fmtINR(prices.gold995)}</td>
                <td style="padding: 0.35rem 0.3rem; text-align: right; font-family: var(--font-mono);">${fmtINR(prices.gold995BidExGst)}</td>
                <td style="padding: 0.35rem 0.3rem; text-align: right; font-family: var(--font-mono);">${fmtINR(prices.gold995Bid)}</td>
                <td style="padding: 0.35rem 0.3rem; text-align: right; font-family: var(--font-mono);">${fmtINR(prices.gold995Gram, 2)}</td>
              </tr>
              <tr style="border-bottom: 1px solid var(--border-soft);">
                <td style="padding: 0.35rem 0.3rem; font-weight: 600; color: var(--gold-cream);">916 (22K)</td>
                <td style="padding: 0.35rem 0.3rem; text-align: right; font-family: var(--font-mono);">${fmtINR(prices.gold916ExGst)}</td>
                <td style="padding: 0.35rem 0.3rem; text-align: right; font-family: var(--font-mono);">${fmtINR(prices.gold916)}</td>
                <td style="padding: 0.35rem 0.3rem; text-align: right; font-family: var(--font-mono);">${fmtINR(prices.gold916BidExGst)}</td>
                <td style="padding: 0.35rem 0.3rem; text-align: right; font-family: var(--font-mono);">${fmtINR(prices.gold916Bid)}</td>
                <td style="padding: 0.35rem 0.3rem; text-align: right; font-family: var(--font-mono);">${fmtINR(prices.gold916Gram, 2)}</td>
              </tr>
              <tr>
                <td style="padding: 0.35rem 0.3rem; font-weight: 600; color: var(--gold-cream);">750 (18K)</td>
                <td style="padding: 0.35rem 0.3rem; text-align: right; font-family: var(--font-mono);">${fmtINR(prices.gold18ExGst)}</td>
                <td style="padding: 0.35rem 0.3rem; text-align: right; font-family: var(--font-mono);">${fmtINR(prices.gold18)}</td>
                <td style="padding: 0.35rem 0.3rem; text-align: right; font-family: var(--font-mono);">${fmtINR(prices.gold18BidExGst)}</td>
                <td style="padding: 0.35rem 0.3rem; text-align: right; font-family: var(--font-mono);">${fmtINR(prices.gold18Bid)}</td>
                <td style="padding: 0.35rem 0.3rem; text-align: right; font-family: var(--font-mono);">${fmtINR(prices.gold18Gram, 2)}</td>
              </tr>
            </tbody>
          </table>
        </div>

        <!-- Silver Rates Table -->
        <div class="deck-section" style="margin-bottom: 1rem;">
          <h2 style="margin: 0 0 0.5rem; font-size: 0.85rem; font-weight: 700; color: var(--text); text-transform: uppercase; letter-spacing: 0.08em;">Silver Rates — Per 1 Kilogram</h2>
          <table style="width: 100%; border-collapse: collapse; font-size: 0.7rem;">
            <thead>
              <tr style="background: var(--surface-2); border-bottom: 1px solid var(--border);">
                <th style="padding: 0.4rem 0.3rem; text-align: left; font-weight: 600; color: var(--text);">Purity</th>
                <th style="padding: 0.4rem 0.3rem; text-align: right; font-weight: 600; color: var(--text);">Ask (Sell) ex-GST</th>
                <th style="padding: 0.4rem 0.3rem; text-align: right; font-weight: 600; color: var(--text);">Ask incl. ${sStat.gstPct}% GST</th>
                <th style="padding: 0.4rem 0.3rem; text-align: right; font-weight: 600; color: var(--text);">Bid (Buy) ex-GST</th>
                <th style="padding: 0.4rem 0.3rem; text-align: right; font-weight: 600; color: var(--text);">Bid incl. ${sStat.gstPct}% GST</th>
                <th style="padding: 0.4rem 0.3rem; text-align: right; font-weight: 600; color: var(--text);">Per Gram (Ask)</th>
              </tr>
            </thead>
            <tbody>
              <tr style="border-bottom: 1px solid var(--border-soft);">
                <td style="padding: 0.35rem 0.3rem; font-weight: 600; color: var(--text);">999 Fine</td>
                <td style="padding: 0.35rem 0.3rem; text-align: right; font-family: var(--font-mono);">${fmtINR(prices.silver999ExGst)}</td>
                <td style="padding: 0.35rem 0.3rem; text-align: right; font-family: var(--font-mono);">${fmtINR(prices.silver999)}</td>
                <td style="padding: 0.35rem 0.3rem; text-align: right; font-family: var(--font-mono);">${fmtINR(prices.silver999BidExGst)}</td>
                <td style="padding: 0.35rem 0.3rem; text-align: right; font-family: var(--font-mono);">${fmtINR(prices.silver999Bid)}</td>
                <td style="padding: 0.35rem 0.3rem; text-align: right; font-family: var(--font-mono);">${fmtINR(prices.silver999Gram, 2)}</td>
              </tr>
              <tr style="border-bottom: 1px solid var(--border-soft);">
                <td style="padding: 0.35rem 0.3rem; font-weight: 600; color: var(--text);">925 Sterling</td>
                <td style="padding: 0.35rem 0.3rem; text-align: right; font-family: var(--font-mono);">${fmtINR(prices.silver925ExGst)}</td>
                <td style="padding: 0.35rem 0.3rem; text-align: right; font-family: var(--font-mono);">${fmtINR(prices.silver925)}</td>
                <td style="padding: 0.35rem 0.3rem; text-align: right; font-family: var(--font-mono);">${fmtINR(prices.silver925BidExGst)}</td>
                <td style="padding: 0.35rem 0.3rem; text-align: right; font-family: var(--font-mono);">${fmtINR(prices.silver925Bid)}</td>
                <td style="padding: 0.35rem 0.3rem; text-align: right; font-family: var(--font-mono);">${fmtINR(prices.silver925Gram, 2)}</td>
              </tr>
              <tr>
                <td style="padding: 0.35rem 0.3rem; font-weight: 600; color: var(--text);">750 (MCX est.)</td>
                <td style="padding: 0.35rem 0.3rem; text-align: right; font-family: var(--font-mono);">${fmtINR(prices.silver750ExGst)}</td>
                <td style="padding: 0.35rem 0.3rem; text-align: right; font-family: var(--font-mono);">${fmtINR(prices.silver750)}</td>
                <td style="padding: 0.35rem 0.3rem; text-align: right; font-family: var(--font-mono);">${fmtINR(prices.silver750BidExGst)}</td>
                <td style="padding: 0.35rem 0.3rem; text-align: right; font-family: var(--font-mono);">${fmtINR(prices.silver750Bid)}</td>
                <td style="padding: 0.35rem 0.3rem; text-align: right; font-family: var(--font-mono);">${fmtINR(prices.silver750Gram, 2)}</td>
              </tr>
            </tbody>
          </table>
        </div>

        <!-- Global Spot Reference -->
        <div class="deck-spot" style="display: flex; flex-wrap: wrap; justify-content: space-between; gap: 0.5rem; font-size: 0.65rem; color: var(--text-muted); padding: 0.5rem; background: var(--surface-inset); border-radius: 0.5rem; border: 1px solid var(--border-soft); margin-bottom: 0.75rem;">
          <span>Global Spot: XAU $${Number(prices.spotGold).toFixed(2)}/oz · XAG $${Number(prices.spotSilver).toFixed(2)}/oz</span>
          <span>USD/INR: ₹${Number(prices.usdInr).toFixed(2)}</span>
          <span>Per Gram: Au $${Number(prices.spotGold / TROY_OZ_TO_GRAMS).toFixed(2)} · Ag $${Number(prices.spotSilver / TROY_OZ_TO_GRAMS).toFixed(4)}</span>
        </div>

        <!-- Footer -->
        <div class="deck-footer" style="text-align: center; font-size: 0.6rem; color: var(--text-dim); line-height: 1.6;">
          <p style="margin: 0;">Satyanarayan Jewellers — Plot D37, Sector 7, Markat Nagar (CDA), Cuttack, Odisha 753014</p>
          <p style="margin: 0.25rem 0 0;">GSTIN: ${SHOP_GSTIN} · Rates are indicative · Making charges extra · E.&amp;O.E.</p>
          <p style="margin: 0.25rem 0 0;">Subject to Cuttack jurisdiction</p>
        </div>
      </div>
    `;
  }

  function renderBillSlip() {
    syncBillMetaFromInputs();
    const totals = computeBillTotals(state.bill);
    const listEl = $('bill-lines-list');
    if (listEl) {
      if (!totals.lines.length) {
        listEl.innerHTML = '<div class="empty-state" style="padding:0.85rem;font-size:0.75rem;">No items added yet. Fill item details above or pick from Catalogue.</div>';
      } else {
        listEl.innerHTML = totals.lines.map((ln) => `
          <div class="bill-line-card">
            <div style="min-width:0;">
              <div style="font-size:0.8rem;font-weight:700;color:var(--text);">${escapeHtml(ln.desc)}</div>
              <div class="bill-line-meta tabular">${escapeHtml(ln.metal)} · ${ln.weight.toFixed(3)}g @ ${fmtINR(ln.ratePerGram)}/g · Making ${escapeHtml(ln.makingLabel)}${ln.huid ? ` · HUID ${escapeHtml(ln.huid)}` : ''}</div>
            </div>
            <div style="display:flex;align-items:center;gap:0.45rem;flex-shrink:0;">
              <strong class="tabular" style="font-size:0.82rem;color:var(--gold-light);">${fmtINR(ln.lineTotal)}</strong>
              <button type="button" class="btn btn-red btn-xs" data-del-bill-line="${escapeHtml(ln.id)}" aria-label="Remove line">✕</button>
            </div>
          </div>
        `).join('');
      }
    }
    const paper = $('bill-preview-paper');
    if (paper) paper.innerHTML = renderBillSlipHtml(state.bill, totals);
  }

  function addCatalogItemToBill(item) {
    if (!item) return;
    const metal = inferMetalCode(item.category, item.purity);
    const w = Math.max(0, Number(item.weight) || 0);
    const useFlatPrice = !(w > 0) && Number(item.price) > 0;
    const isSilver = metal === 'S999' || metal === 'S925';
    const gstMult = 1 + (statutoryRatesFor(isSilver ? 'silver' : 'gold').gstPct / 100);
    const flatTaxable = item.priceBasis === 'metal'
      ? Math.round(Number(item.price))
      : Math.round(Number(item.price) / gstMult);
    const mk = resolveItemMaking(item);
    state.bill.lines.push({
      id: `bl-${Date.now()}-${Math.random().toString(36).slice(2, 5)}`,
      desc: item.name || 'Jewellery Item',
      metal,
      huid: item.sku || '',
      weight: w,
      ratePerGram: 0,
      makingVal: useFlatPrice ? flatTaxable : (mk.makingType === 'per_g' ? mk.makingPerGram : (mk.makingPct > 0 ? mk.makingPct : 10)),
      makingType: useFlatPrice ? 'flat' : mk.makingType
    });
    switchView('settings');
    switchSubtab('bill');
    showToast(`Added "${item.name}" to GST Bill Slip.`, 'success');
  }

  function printHtmlInSlipSheet(innerHtml) {
    const sheet = $('admin-print-sheet');
    if (!sheet) { window.print(); return; }
    sheet.innerHTML = innerHtml;
    document.body.classList.add('printing-slip');
    const cleanup = () => {
      document.body.classList.remove('printing-slip');
      window.removeEventListener('afterprint', cleanup);
    };
    window.addEventListener('afterprint', cleanup);
    window.print();
    setTimeout(cleanup, 1200);
  }

  function loadOrderBook() {
    try {
      const parsed = JSON.parse(lsGet(STORAGE_KEYS.orderBook, '[]'));
      if (Array.isArray(parsed)) {
        state.orders.items = parsed.map(sanitizeOrderRecord).filter(Boolean);
      }
    } catch {
      state.orders.items = [];
    }
    updateOrderBadges();
  }

  function persistOrderBook() {
    lsSet(STORAGE_KEYS.orderBook, JSON.stringify(state.orders.items));
    updateOrderBadges();
  }

  function updateOrderBadges() {
    const activeCount = state.orders.items.filter((o) => o.status !== 'Delivered').length;
    ['top-orders-badge', 'desk-orders-badge', 'subtab-orders-badge'].forEach((id) => {
      const el = $(id);
      if (!el) return;
      el.textContent = String(activeCount);
      el.classList.toggle('hidden', activeCount === 0);
    });
  }

  function renderOrderBook() {
    updateOrderBadges();
    const listEl = $('ord-list');
    const subEl = $('ord-summary-sub');
    const activeOrders = state.orders.items.filter((o) => o.status !== 'Delivered');
    const totalAdvance = activeOrders.reduce((acc, o) => acc + (Number(o.advance) || 0), 0);
    if (subEl) {
      subEl.textContent = `${activeOrders.length} active order${activeOrders.length === 1 ? '' : 's'} · ${fmtINR(totalAdvance)} advance held`;
    }
    if (!listEl) return;

    const today = todayIstIso();
    const f = state.orders.filter;
    const filtered = state.orders.items.filter((o) => {
      if (f === 'active') return o.status !== 'Delivered';
      if (f === 'Ready') return o.status === 'Ready';
      if (f === 'Delivered') return o.status === 'Delivered';
      return true;
    });

    if (!filtered.length) {
      listEl.innerHTML = '<div class="empty-state" style="padding:1.25rem;">No customer orders in this view. Record custom orders &amp; advance rate-locks on the left.</div>';
      return;
    }

    listEl.innerHTML = filtered.map((o) => {
      const isDelivered = o.status === 'Delivered';
      const isOverdue = !isDelivered && o.dueDate && o.dueDate < today;
      const statusPill = o.status === 'Ready'
        ? 'pill-green'
        : o.status === 'Karigar'
          ? 'pill-blue'
          : o.status === 'Delivered'
            ? ''
            : 'pill-gold';
      return `
        <div class="order-card${isOverdue ? ' is-overdue' : ''}${isDelivered ? ' is-delivered' : ''}">
          <div style="min-width:0;flex:1;">
            <div style="display:flex;align-items:center;gap:0.4rem;flex-wrap:wrap;margin-bottom:0.2rem;">
              <strong style="font-size:0.84rem;">${escapeHtml(o.customerName)}</strong>
              <span class="pill ${statusPill}" style="padding:0.08rem 0.45rem;font-size:0.62rem;">${escapeHtml(o.status)}</span>
              ${isOverdue ? '<span class="pill pill-red" style="padding:0.08rem 0.42rem;font-size:0.6rem;">Overdue</span>' : ''}
            </div>
            <div style="font-size:0.78rem;color:var(--text-2);font-weight:600;">${escapeHtml(o.item)}</div>
            <div class="bill-line-meta tabular">
              ${escapeHtml(o.metal)}${o.weight > 0 ? ` · ~${Number(o.weight).toFixed(2)}g` : ''}
              ${o.lockedRate > 0 ? ` · Locked @ ${fmtINR(o.lockedRate)}/g` : ''}
              ${o.advance > 0 ? ` · Adv: ${fmtINR(o.advance)}` : ''}
              ${o.dueDate ? ` · Due: ${escapeHtml(o.dueDate)}` : ''}
            </div>
            ${o.note ? `<div style="font-size:0.7rem;color:var(--text-dim);margin-top:0.2rem;">${escapeHtml(o.note)}</div>` : ''}
          </div>
          <div style="display:flex;flex-wrap:wrap;gap:0.35rem;align-items:center;">
            <select class="select" data-ord-status="${escapeHtml(o.id)}" style="width:auto;padding:0.25rem 0.45rem;font-size:0.7rem;" aria-label="Order status">
              <option value="Booked"${o.status === 'Booked' ? ' selected' : ''}>Booked</option>
              <option value="Karigar"${o.status === 'Karigar' ? ' selected' : ''}>Karigar</option>
              <option value="Ready"${o.status === 'Ready' ? ' selected' : ''}>Ready</option>
              <option value="Delivered"${o.status === 'Delivered' ? ' selected' : ''}>Delivered</option>
            </select>
            <button type="button" class="btn btn-green btn-xs" data-ord-wa="${escapeHtml(o.id)}">WhatsApp</button>
            <button type="button" class="btn btn-ghost btn-xs" data-ord-to-bill="${escapeHtml(o.id)}" title="Convert order to GST Bill Slip">→ Bill</button>
            <button type="button" class="btn btn-red btn-xs" data-ord-del="${escapeHtml(o.id)}" aria-label="Delete order">✕</button>
          </div>
        </div>
      `;
    }).join('');
  }

  function buildTagCardHtml(item) {
    const qrTarget = `https://satyanarayanjewellery.github.io/shop/#products?sku=${encodeURIComponent(item.sku || item.id)}`;
    const qrSvg = generateQrSvg(qrTarget, 96);
    const priceLine = Number(item.price) > 0 ? fmtINR(Number(item.price)) : 'Price on Request';
    return `
      <div class="tag-preview-card">
        <div class="tag-qr">${qrSvg}</div>
        <div class="tag-info">
          <div class="tag-brand">SATYANARAYAN JEWELLERS</div>
          <div class="tag-title">${escapeHtml(item.name)}</div>
          <div class="tag-meta">
            ${escapeHtml(item.category || 'Gold')}${item.purity ? ` · ${escapeHtml(item.purity)}` : ''}<br/>
            ${Number(item.weight) > 0 ? `Net Wt: <strong>${Number(item.weight).toFixed(3)} g</strong>` : 'BIS Hallmarked'}
            ${item.sku ? `<br/>SKU: <strong>${escapeHtml(item.sku)}</strong>` : ''}
          </div>
          <div class="tag-price">${priceLine}</div>
        </div>
      </div>
    `;
  }

  function openTagModal(id, src) {
    const item = findItem(id, src);
    if (!item) return;
    state.admin.tagItem = item;
    const stage = $('tag-preview-stage');
    if (stage) stage.innerHTML = buildTagCardHtml(item);
    openDialog('tag-modal');
  }

  function downloadTextFile(filename, content, mime = 'text/plain;charset=utf-8') {
    const blob = new Blob([content], { type: mime });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  // =========================================================================
  // COLOUR THEME (Studio Onyx / Showroom Ivory)
  // =========================================================================
  // The boot script in index.html paints the saved theme before first frame; this controller
  // keeps the header toggle, the OS theme-colour chrome and localStorage in sync afterwards.
  function currentTheme() {
    if (typeof document === 'undefined') return 'dark';
    return document.documentElement.getAttribute('data-theme') === 'light' ? 'light' : 'dark';
  }

  function applyTheme(theme, { persist = true } = {}) {
    const next = theme === 'light' ? 'light' : 'dark';
    if (typeof document !== 'undefined') {
      document.documentElement.setAttribute('data-theme', next);
      const meta = typeof document.querySelector === 'function' ? document.querySelector('meta[name="theme-color"]') : null;
      if (meta && typeof meta.setAttribute === 'function' && THEME_META_COLORS[next]) {
        meta.setAttribute('content', THEME_META_COLORS[next]);
      }
    }
    if (persist) lsSet(ADMIN_THEME_KEY, next);
    renderThemeToggle();
    return next;
  }

  function renderThemeToggle() {
    const dark = currentTheme() === 'dark';
    const announce = (btn) => {
      if (!btn) return;
      btn.setAttribute('aria-pressed', dark ? 'false' : 'true');
      btn.setAttribute('aria-label', dark ? 'Switch to the bright showroom theme' : 'Switch to the dark onyx theme');
      btn.title = dark ? 'Bright showroom theme' : 'Dark onyx theme';
    };
    // Header switch: sun while dark (tap for daylight), moon while light.
    const btn = $('btn-theme-toggle');
    if (btn) {
      announce(btn);
      const sun = btn.querySelector('.theme-icon-sun');
      const moon = btn.querySelector('.theme-icon-moon');
      if (sun) sun.classList.toggle('hidden', !dark);
      if (moon) moon.classList.toggle('hidden', dark);
      const label = $('theme-toggle-label');
      if (label) label.textContent = dark ? 'Bright' : 'Dark';
    }
    // Sign-in gate switch: the header is not on screen yet, so it carries its own control.
    const gateBtn = $('btn-theme-gate');
    if (gateBtn) {
      announce(gateBtn);
      const gateLabel = $('theme-gate-label');
      if (gateLabel) gateLabel.textContent = dark ? 'Bright theme' : 'Dark theme';
    }
  }

  function toggleTheme() {
    const next = applyTheme(currentTheme() === 'dark' ? 'light' : 'dark');
    showToast(next === 'light' ? 'Bright showroom theme on.' : 'Dark onyx theme on.', 'info');
  }

  function initTheme() {
    let saved = '';
    try { saved = lsGet(ADMIN_THEME_KEY, ''); } catch { saved = ''; }
    if (saved === 'light' || saved === 'dark') applyTheme(saved, { persist: false });
    else renderThemeToggle();
  }

  // =========================================================================
  // PWA LIFECYCLE (INSTALL PROMPT, SW UPDATE & DIAGNOSTICS)
  // =========================================================================
  function isStandaloneMode() {
    return (typeof window !== 'undefined' && window.matchMedia && window.matchMedia('(display-mode: standalone)').matches)
      || (typeof navigator !== 'undefined' && navigator.standalone === true);
  }

  function updateInstallUI() {
    if (!state.pwa.deferredPrompt && typeof window !== 'undefined' && window.__adminDeferredPrompt) {
      state.pwa.deferredPrompt = window.__adminDeferredPrompt;
    }
    const installed = isStandaloneMode();
    const hasPrompt = Boolean(state.pwa.deferredPrompt);
    $('btn-install-header')?.classList.toggle('hidden', installed || !hasPrompt);
    $('btn-install-settings')?.classList.toggle('hidden', installed || !hasPrompt);
    $('auth-install-wrap')?.classList.toggle('hidden', installed || !hasPrompt);
    const status = $('pwa-install-status');
    if (status) {
      status.textContent = installed
        ? 'SJ Admin Desk is installed and running in standalone app mode.'
        : hasPrompt
          ? 'Ready to install as a standalone app on this device.'
          : 'Open directly in Chrome (not an in-app tab). If an older SJ Price Desk copy is installed, remove it once, then install both via their in-app Install buttons (or Chrome 157+).';
    }
    updateDiagnostics();
  }

  async function triggerPwaInstall() {
    const promptEvt = state.pwa.deferredPrompt;
    if (!promptEvt) return;
    promptEvt.prompt();
    const choice = await promptEvt.userChoice.catch(() => ({ outcome: 'dismissed' }));
    state.pwa.deferredPrompt = null;
    if (typeof window !== 'undefined') window.__adminDeferredPrompt = null;
    updateInstallUI();
    if (choice && choice.outcome === 'accepted') {
      showToast('Installing SJ Admin Desk to your home screen!', 'success');
    }
  }

  function updateDiagnostics() {
    const set = (id, v) => { const el = $(id); if (el) el.textContent = v; };
    const swStatus = state.pwa.swReg
      ? (state.pwa.swReg.active ? 'Active (offline ready · scope /admin/)' : 'Installing…')
      : (navigator.serviceWorker ? 'Not registered' : 'Unsupported');
    set('diag-version', ADMIN_APP_VERSION);
    set('diag-sw', swStatus);
    set('diag-display', isStandaloneMode() ? 'Installed Standalone PWA' : 'Browser Tab');
    set('diag-net', navigator.onLine ? 'Online' : 'Offline');
    set('sec-session-meta', `Signed in as @${state.admin.login || 'admin'} · ${CATALOG_REPO_ADMIN}/${CATALOG_REPO_NAME} (${CATALOG_REPO_BRANCH})`);
  }

  function registerAdminServiceWorker() {
    if (!navigator.serviceWorker) return;
    const isSecure = location.protocol === 'https:' || location.hostname === 'localhost' || location.hostname === '127.0.0.1';
    if (!isSecure) return;
    const hadController = Boolean(navigator.serviceWorker.controller);
    navigator.serviceWorker.register('./sw.js', { scope: './', updateViaCache: 'none' }).then((reg) => {
      state.pwa.swReg = reg;
      reg.update().catch(() => {});
      document.addEventListener('visibilitychange', () => {
        if (document.visibilityState === 'visible') reg.update().catch(() => {});
      });
      if (reg.waiting) {
        state.pwa.waitingWorker = reg.waiting;
        reg.waiting.postMessage({ type: 'SKIP_WAITING' });
        $('sw-update-banner')?.classList.remove('hidden');
      }
      reg.addEventListener('updatefound', () => {
        const next = reg.installing;
        if (!next) return;
        next.addEventListener('statechange', () => {
          if (next.state === 'installed' && navigator.serviceWorker.controller) {
            state.pwa.waitingWorker = next;
            next.postMessage({ type: 'SKIP_WAITING' });
            $('sw-update-banner')?.classList.remove('hidden');
          }
        });
      });
      updateDiagnostics();
    }).catch(() => {});

    // boot.js catches beforeinstallprompt before app.js runs; re-render the install buttons when it fires.
    window.addEventListener('sj-admin-install-available', () => updateInstallUI());

    let reloading = false;
    navigator.serviceWorker.addEventListener('controllerchange', () => {
      if (!hadController || reloading) return;
      reloading = true;
      window.location.reload();
    });
  }

  // =========================================================================
  // AUTH GATE & BOOT FLOW
  // =========================================================================
  let liveStarted = false;

  function unlockWorkspace({ token, login, offline = false }) {
    state.admin.token = token;
    state.admin.login = login;
    state.admin.unlocked = true;
    state.admin.offlineSession = offline;
    $('auth-gate')?.classList.add('hidden');
    $('admin-app')?.classList.remove('hidden');
    $('admin-user-label').textContent = `@${login}`;
    const pill = $('admin-user-pill');
    if (pill) {
      pill.className = `pill ${offline ? 'pill-gold' : 'pill-green'}`;
      pill.innerHTML = `<span class="dot ${offline ? 'dot-gold' : 'dot-green'}"></span><span>@${escapeHtml(login)}${offline ? ' (Offline)' : ''}</span>`;
    }
    updateDiagnostics();

    if (!liveStarted) {
      liveStarted = true;
      loadStatutoryRates(true);
      const sharedCity = cityFromStorage();
      if (sharedCity) {
        state.cityId = sharedCity;
        const citySel = $('desk-city');
        if (citySel) citySel.value = sharedCity;
      }
      hydrateCachedRates();
      loadOrderBook();
      connectLiveWebSockets();
      syncMetalsRest(false);
      scheduleFxHeartbeat();
      renderClockAndMarket();
      setInterval(renderClockAndMarket, 1000);
      setInterval(renderLiveStatusBadge, 10000);
      setInterval(renderParityCard, 15000);
    } else {
      loadOrderBook();
    }
    refreshAllCatalog();

    // Honor PWA shortcut hash (#catalog, #exchanges, #accuracy, #settings)
    const hash = (location.hash || '').replace(/^#/, '').toLowerCase();
    if (['desk', 'catalog', 'exchanges', 'accuracy', 'settings'].includes(hash)) {
      switchView(hash);
    } else {
      switchView('desk');
    }
  }

  function lockWorkspace(clearToken = false) {
    if (clearToken) {
      storeGitHubToken('', false);
      lsRemove(ADMIN_VERIFIED_META_KEY);
    }
    const tokenInp = $('auth-token-input');
    if (tokenInp) {
      tokenInp.value = '';
      tokenInp.type = 'password';
    }
    const toggleBtn = $('btn-auth-toggle-vis');
    if (toggleBtn) toggleBtn.textContent = 'Show';
    state.admin.unlocked = false;
    state.admin.offlineSession = false;
    state.admin.token = '';
    if (clearToken) state.admin.login = '';
    revokeLightboxObjectUrls();
    clearPendingFiles();
    $('admin-app')?.classList.add('hidden');
    $('auth-gate')?.classList.remove('hidden');
    $('auth-error')?.classList.add('hidden');
    logAudit('Admin desk locked', clearToken ? 'Session closed and stored token removed' : 'Token cleared from inputs');
  }

  async function tryAutoRestoreSession() {
    const saved = getStoredGitHubToken();
    if (!saved) return;
    $('auth-checking')?.classList.remove('hidden');
    try {
      const verified = await verifyGitHubToken(saved);
      saveVerifiedMeta(verified.token, verified.login);
      unlockWorkspace({ token: verified.token, login: verified.login, offline: false });
    } catch (err) {
      if (err && err.authError) {
        storeGitHubToken('', false);
        lsRemove(ADMIN_VERIFIED_META_KEY);
        const errEl = $('auth-error');
        if (errEl) { errEl.textContent = err.message; errEl.classList.remove('hidden'); }
      } else {
        // Offline resilience: allow cached admin desk ONLY if this exact token was verified before.
        const meta = readVerifiedMeta();
        if (meta && meta.fp === tokenFingerprint(saved)) {
          unlockWorkspace({ token: saved, login: meta.login || CATALOG_REPO_ADMIN, offline: true });
        }
      }
    } finally {
      $('auth-checking')?.classList.add('hidden');
    }
  }

  // =========================================================================
  // EVENT BINDINGS
  // =========================================================================
  function setImportStatus(message) {
    const el = $('import-backup-status');
    if (el) el.textContent = message;
  }

  function buildBackupPayload() {
    return {
      app: 'SJ Admin Desk',
      version: ADMIN_APP_VERSION,
      exportedAt: new Date().toISOString(),
      gstin: SHOP_GSTIN,
      orders: state.orders.items,
      // Draft photos live in IndexedDB blobs and cannot ride inside JSON; the draft record
      // still restores so the price/spec work is never lost.
      drafts: state.admin.localItems.map((draft) => {
        const copy = { ...draft };
        delete copy.media;
        return { ...copy, media: [] };
      })
    };
  }

  function handleBackupFile(file) {
    if (!file) return;
    const reader = new FileReader();
    reader.onerror = () => {
      setImportStatus('Could not read that file. Try the original .json backup.');
      showToast('Could not read the backup file.', 'error');
    };
    reader.onload = () => {
      const result = validateBackupPayload(String(reader.result || ''));
      if (result.fatal || (!result.orders.length && !result.drafts.length)) {
        setImportStatus(`Import failed: ${result.errors.join(' ') || 'no records found.'}`);
        showToast('Backup rejected — nothing to restore.', 'error');
        return;
      }
      const warnings = result.errors.length ? `\n\nWarnings: ${result.errors.join(' ')}` : '';
      openConfirm(
        'Restore This Backup?',
        `Import ${result.orders.length} order(s) and ${result.drafts.length} local draft(s)? Existing records with the same ID are replaced; published website items are never touched.${warnings}`,
        'Restore',
        async () => {
          closeConfirm();
          const applied = await applyBackupImport(result);
          const note = result.errors.length ? ` (${result.errors.length} warning${result.errors.length === 1 ? '' : 's'})` : '';
          setImportStatus(`Restored ${applied.orders} order(s) and ${applied.drafts} draft(s)${note}.`);
          showToast(`Backup restored: ${applied.orders} order(s), ${applied.drafts} draft(s)${note}.`, 'success');
        }
      );
    };
    reader.readAsText(file);
  }

  function bindAdminInsightEvents() {
    $('btn-print-inventory')?.addEventListener('click', () => {
      const items = inventoryPool();
      if (!items.length) return showToast('No inventory items to print.', 'alert');
      printHtmlInSlipSheet(buildInventoryPrintHtml(items));
      logAudit('Printed inventory sheet', `${items.length} item(s)`);
    });
    $('btn-export-lowstock')?.addEventListener('click', () => {
      const items = lowStockItems(inventoryPool());
      if (!items.length) return showToast('No low-stock items right now.', 'info');
      downloadTextFile(`sj-low-stock-${todayIstIso()}.csv`, catalogItemsToCsv(items), 'text/csv;charset=utf-8');
      logAudit('Exported low-stock CSV', `${items.length} item(s)`);
      showToast(`Exported ${items.length} low-stock item(s).`, 'success');
    });
    $('btn-export-audit')?.addEventListener('click', () => {
      const entries = readAuditLog();
      if (!entries.length) return showToast('Audit log is empty.', 'alert');
      downloadTextFile(`sj-admin-audit-${todayIstIso()}.csv`, auditEntriesToCsv(entries), 'text/csv;charset=utf-8');
      showToast(`Exported ${entries.length} audit entr${entries.length === 1 ? 'y' : 'ies'}.`, 'success');
    });
    $('btn-clear-audit')?.addEventListener('click', () => {
      if (!readAuditLog().length) return showToast('Audit log is already empty.', 'info');
      openConfirm('Clear Audit Log?', 'This removes every recorded admin action stored on this device. Export a copy first if you need it.', 'Clear Log', () => {
        closeConfirm();
        lsRemove(ADMIN_AUDIT_KEY);
        renderAuditLog();
        showToast('Audit log cleared on this device.', 'success');
      });
    });
    $('btn-import-backup')?.addEventListener('click', () => $('import-backup-input')?.click());
    $('import-backup-input')?.addEventListener('change', (e) => {
      const file = e.target.files && e.target.files[0];
      e.target.value = '';
      handleBackupFile(file);
    });
    $('btn-export-backup-here')?.addEventListener('click', () => {
      const payload = buildBackupPayload();
      downloadTextFile(`sj-admin-backup-${todayIstIso()}.json`, `${JSON.stringify(payload, null, 2)}\n`, 'application/json;charset=utf-8');
      let prevMeta = {};
      try { prevMeta = JSON.parse(lsGet(ADMIN_BACKUP_META_KEY, '{}')) || {}; } catch { prevMeta = {}; }
      lsSet(ADMIN_BACKUP_META_KEY, JSON.stringify({ ...prevMeta, exportedAt: payload.exportedAt, orders: state.orders.items.length, drafts: state.admin.localItems.length }));
      renderBackupCard();
      logAudit('Downloaded JSON backup', `${state.orders.items.length} order(s), ${state.admin.localItems.length} draft(s)`);
      showToast('Fresh JSON backup downloaded.', 'success');
    });
    $('btn-open-customer-shop')?.addEventListener('click', () => {
      // #shop is the collection view; the showroom strip (address, open/closed, call,
      // directions) is rendered at the top of it from shop-config.js.
      window.open('../index.html#shop', '_blank', 'noopener,noreferrer');
    });
    $('btn-refresh-profile')?.addEventListener('click', () => {
      renderShopProfileCard();
      showToast('Shop profile re-checked from shop-config.js.', 'info');
    });
    $('btn-refresh-diagnostics')?.addEventListener('click', () => {
      renderClientDiagnosticsCard();
      showToast('Customer diagnostics refreshed.', 'info');
    });
    $('btn-clear-client-errors')?.addEventListener('click', () => {
      openConfirm('Clear Customer Error Log?', 'Removes the locally stored crash reports recorded by the customer price desk on this device.', 'Clear Errors', () => {
        closeConfirm();
        lsRemove(CLIENT_ERRORS_KEY);
        renderClientDiagnosticsCard();
        showToast('Customer error log cleared.', 'success');
      });
    });
  }

  function bindEvents() {
    bindAdminInsightEvents();
    // Auth Gate
    $('btn-auth-toggle-vis')?.addEventListener('click', () => {
      const inp = $('auth-token-input');
      const btn = $('btn-auth-toggle-vis');
      const show = inp.type === 'password';
      inp.type = show ? 'text' : 'password';
      btn.textContent = show ? 'Hide' : 'Show';
    });

    $('auth-form')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      const errEl = $('auth-error');
      const btn = $('btn-auth-submit');
      errEl.classList.add('hidden');
      btn.disabled = true;
      btn.textContent = 'Verifying…';
      try {
        const raw = $('auth-token-input').value;
        const verified = await verifyGitHubToken(raw);
        storeGitHubToken(verified.token);
        lsRemove(ADMIN_VERIFIED_META_KEY);
        unlockWorkspace({ token: verified.token, login: verified.login, offline: false });
        showToast(`Welcome back, @${verified.login}!`, 'success');
      } catch (err) {
        errEl.textContent = err?.message || 'Verification failed.';
        errEl.classList.remove('hidden');
      } finally {
        btn.disabled = false;
        btn.textContent = 'Verify & Open Admin Desk';
      }
    });

    // Header & Nav
    document.querySelectorAll('[data-view]').forEach((btn) => {
      btn.addEventListener('click', () => switchView(btn.dataset.view));
    });
    document.querySelectorAll('[data-jump-view]').forEach((btn) => {
      btn.addEventListener('click', () => switchView(btn.dataset.jumpView));
    });
    document.querySelectorAll('[data-jump-subtab]').forEach((btn) => {
      btn.addEventListener('click', () => {
        switchView('settings');
        switchSubtab(btn.dataset.jumpSubtab);
      });
    });
    document.querySelectorAll('[data-subtab]').forEach((btn) => {
      btn.addEventListener('click', () => switchSubtab(btn.dataset.subtab));
    });
    // Arrow/Home/End keys move between settings tabs (single Tab stop, WAI-ARIA pattern).
    $('settings-subtab-list')?.addEventListener('keydown', (e) => {
      const tabs = Array.from(document.querySelectorAll('#settings-subtab-list [role="tab"]'));
      if (!tabs.length) return;
      const idx = tabs.indexOf(document.activeElement);
      if (idx < 0) return;
      let next = null;
      if (e.key === 'ArrowRight' || e.key === 'ArrowDown') next = tabs[(idx + 1) % tabs.length];
      else if (e.key === 'ArrowLeft' || e.key === 'ArrowUp') next = tabs[(idx - 1 + tabs.length) % tabs.length];
      else if (e.key === 'Home') next = tabs[0];
      else if (e.key === 'End') next = tabs[tabs.length - 1];
      if (!next) return;
      e.preventDefault();
      next.focus();
      next.click();
    });

    $('btn-theme-toggle')?.addEventListener('click', toggleTheme);

    $('btn-theme-gate')?.addEventListener('click', toggleTheme);
    $('btn-lock-admin')?.addEventListener('click', () => { lockWorkspace(false); showToast('Admin Desk locked.', 'info'); });
    $('btn-sec-lock')?.addEventListener('click', () => { lockWorkspace(false); showToast('Admin Desk locked.', 'info'); });
    $('btn-sec-disconnect')?.addEventListener('click', () => {
      openConfirm('Disconnect Admin Token?', 'Your admin token will be removed from this device and you will need to paste it again to sign in.', 'Disconnect', () => {
        closeConfirm();
        lockWorkspace(true);
        showToast('Admin token disconnected.', 'info');
      });
    });

    // Desk controls & Broadcast
    $('desk-city')?.addEventListener('change', (e) => {
      if (CITIES[e.target.value]) {
        state.cityId = e.target.value;
        rememberCity(state.cityId);
        repriceAndRender(false);
        renderParityCard();
        showToast(`Location set to ${CITIES[state.cityId].name} — Customer PWA follows on its next refresh.`, 'success');
      }
    });
    $('btn-refresh-parity')?.addEventListener('click', () => {
      renderParityCard();
      showToast('Rechecked Admin vs Customer price parity.', 'info');
    });
    $('btn-mode-inr')?.addEventListener('click', () => {
      state.marketMode = 'INR';
      $('btn-mode-inr').classList.add('is-active');
      $('btn-mode-usd').classList.remove('is-active');
      $('inr-board').classList.remove('hidden');
      $('usd-board').classList.add('hidden');
    });
    $('btn-mode-usd')?.addEventListener('click', () => {
      state.marketMode = 'USD';
      $('btn-mode-usd').classList.add('is-active');
      $('btn-mode-inr').classList.remove('is-active');
      $('usd-board').classList.remove('hidden');
      $('inr-board').classList.add('hidden');
    });
    $('btn-refresh-rates')?.addEventListener('click', () => {
      connectLiveWebSockets();
      syncMetalsRest(true);
    });
    $('btn-copy-rates')?.addEventListener('click', async () => {
      const text = buildRatesShareText();
      if (!text) return showToast('Waiting for live rates…', 'alert');
      try {
        await navigator.clipboard.writeText(text);
        showToast('Formatted Cuttack rates copied to clipboard.', 'success');
      } catch { showToast('Clipboard unavailable on this browser.', 'alert'); }
    });
    $('btn-share-wa')?.addEventListener('click', () => {
      const text = buildRatesShareText();
      if (!text) return showToast('Waiting for live rates…', 'alert');
      window.open(whatsappShareHref(text), '_blank', 'noopener,noreferrer');
    });
    $('btn-native-share')?.addEventListener('click', async () => {
      const text = buildRatesShareText();
      if (!text) return showToast('Waiting for live rates…', 'alert');
      if (navigator.share) {
        try { await navigator.share({ title: 'Satyanarayan Jewellers Live Rates', text }); return; } catch { /* cancelled */ }
      }
      try {
        await navigator.clipboard.writeText(text);
        showToast('Copied rates (native Share Sheet unavailable here).', 'info');
      } catch { /* ignore */ }
    });
    $('btn-print-rates')?.addEventListener('click', () => window.print());
    $('btn-print-deck')?.addEventListener('click', () => {
      if (!state.prices) return showToast('Waiting for live rates…', 'alert');
      printHtmlInSlipSheet(renderPriceDeckHtml());
    });

    // Upload Studio
    const dz = $('upload-dropzone');
    const fileInput = $('upload-media-input');
    const camInput = $('upload-camera-input');
    const vidInput = $('upload-video-input');
    $('btn-pick-files')?.addEventListener('click', (e) => { e.stopPropagation(); fileInput?.click(); });
    $('btn-take-photo')?.addEventListener('click', (e) => { e.stopPropagation(); camInput?.click(); });
    $('btn-record-video')?.addEventListener('click', (e) => { e.stopPropagation(); vidInput?.click(); });
    dz?.addEventListener('click', () => fileInput?.click());
    dz?.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); fileInput?.click(); } });
    dz?.addEventListener('dragover', (e) => { e.preventDefault(); dz.classList.add('is-dragover'); });
    dz?.addEventListener('dragleave', () => dz.classList.remove('is-dragover'));
    dz?.addEventListener('drop', (e) => {
      e.preventDefault();
      dz.classList.remove('is-dragover');
      addPendingFiles(e.dataTransfer?.files);
    });
    fileInput?.addEventListener('change', (e) => { addPendingFiles(e.target.files); e.target.value = ''; });
    camInput?.addEventListener('change', (e) => { addPendingFiles(e.target.files); e.target.value = ''; });
    vidInput?.addEventListener('change', (e) => { addPendingFiles(e.target.files); e.target.value = ''; });

    $('upload-previews')?.addEventListener('click', (e) => {
      const btn = e.target.closest('[data-remove-pending]');
      if (!btn) return;
      const idx = Number(btn.dataset.removePending);
      if (state.admin.pendingFiles[idx]) {
        try { URL.revokeObjectURL(state.admin.pendingFiles[idx].previewUrl); } catch { /* ignore */ }
        state.admin.pendingFiles.splice(idx, 1);
        renderPendingFiles();
      }
    });

    document.querySelectorAll('[data-fill-purity]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const inp = $('f-purity');
        if (inp) inp.value = btn.dataset.fillPurity;
        if (btn.dataset.fillPurity.toLowerCase().includes('silver') || btn.dataset.fillPurity === '925 Sterling') {
          if ($('f-category')) $('f-category').value = 'Silver';
        } else if ($('f-category')) {
          $('f-category').value = 'Gold';
        }
        updateAutoPriceHint();
      });
    });

    ['f-category', 'f-purity', 'f-weight', 'f-making'].forEach((id) => {
      $(id)?.addEventListener('input', updateAutoPriceHint);
      $(id)?.addEventListener('change', updateAutoPriceHint);
    });

    // Making % ⇄ ₹/gram: sync both forms' controls, then refresh the live estimate.
    syncMakingControls('f');
    syncMakingControls('edit');
    $('f-making-type')?.addEventListener('change', () => { syncMakingControls('f'); updateAutoPriceHint(); });
    $('edit-making-type')?.addEventListener('change', () => syncMakingControls('edit'));

    $('f-price')?.addEventListener('input', () => { delete $('f-price').dataset.basis; });
    $('btn-f-autoprice')?.addEventListener('click', () => {
      if (!state.prices) return showToast('Waiting for live bullion rates…', 'alert');
      const w = Math.max(0, Number($('f-weight')?.value) || 0);
      if (!(w > 0)) return showToast('Enter item weight (g) first to auto-calculate price.', 'alert');
      const est = computeAutoItemPrice({
        category: $('f-category')?.value || 'Gold',
        purity: ($('f-purity')?.value || '').trim(),
        weight: w,
        ...readMakingFromForm('f'),
        includeGst: true
      });
      if (!est) return showToast('Could not calculate live estimate.', 'alert');
      if ($('f-price')) {
        $('f-price').value = String(est.grandTotal);
        // Auto ₹ = metal + making + GST, which is the basis the storefront prints.
        $('f-price').dataset.basis = 'metal_making_gst';
      }
      updateAutoPriceHint();
      showToast(`Filled live ${est.metal} price: ${fmtINR(est.grandTotal)}`, 'success');
    });

    $('btn-reprice-inventory')?.addEventListener('click', () => {
      if (!state.prices) return showToast('Waiting for live bullion rates…', 'alert');
      openConfirm(
        'Live Reprice All Weighted Items?',
        'Updates the published price of every catalogue item with Weight > 0 using today\'s live Cuttack bullion rate + its making charge (% or ₹/gram, as stored) + statutory GST.',
        'Reprice Live',
        async () => {
          closeConfirm();
          if (state.admin.busy) return;
          state.admin.busy = true;
          try {
            const count = await repriceAllPublishedOnGitHub();
            renderCatalog();
            logAudit('Batch reprice', `${count} live item(s) repriced from the live board`);
            showToast(`Repriced ${count} item${count === 1 ? '' : 's'} live on GitHub!`, 'success');
          } catch (err) {
            showToast(err?.message || 'Batch reprice failed.', 'error');
          } finally {
            state.admin.busy = false;
          }
        }
      );
    });

    $('btn-export-csv')?.addEventListener('click', () => {
      const all = [...state.admin.publishedItems, ...state.admin.localItems];
      if (!all.length) return showToast('No inventory items to export.', 'alert');
      const csv = catalogItemsToCsv(all);
      downloadTextFile(`sj-inventory-${todayIstIso()}.csv`, csv, 'text/csv;charset=utf-8');
      showToast(`Exported ${all.length} item(s) to CSV.`, 'success');
    });

    $('btn-export-json')?.addEventListener('click', () => {
      const base = buildBackupPayload();
      const payload = {
        ...base,
        published: state.admin.publishedItems
      };
      downloadTextFile(`sj-admin-backup-${todayIstIso()}.json`, `${JSON.stringify(payload, null, 2)}\n`, 'application/json;charset=utf-8');
      let prevMeta = {};
      try { prevMeta = JSON.parse(lsGet(ADMIN_BACKUP_META_KEY, '{}')) || {}; } catch { prevMeta = {}; }
      lsSet(ADMIN_BACKUP_META_KEY, JSON.stringify({ ...prevMeta, exportedAt: payload.exportedAt, orders: state.orders.items.length, drafts: state.admin.localItems.length }));
      renderBackupCard();
      logAudit('Downloaded JSON backup', `${state.admin.publishedItems.length} live, ${state.admin.localItems.length} draft(s), ${state.orders.items.length} order(s)`);
      showToast('Downloaded JSON backup (Inventory + Drafts + Orders).', 'success');
    });

    $('btn-save-draft')?.addEventListener('click', async () => {
      if (state.admin.busy) return;
      const item = collectUploadForm();
      if (!item) return;
      state.admin.busy = true;
      try {
        item.media = state.admin.pendingFiles.map((f) => ({ type: f.type, mime: f.mime, name: f.file.name, blob: f.file }));
        await saveLocalDraft(item);
        state.admin.localItems.unshift(item);
        $('upload-form').reset();
        resetMakingControls('f');
        clearPendingFiles();
        renderCatalog();
        logAudit('Saved local draft', `${item.name}${item.sku ? ` · ${item.sku}` : ''}`);
        showToast('Saved as Local Draft (stored offline on this device).', 'success');
      } catch (err) {
        showToast(err?.message || 'Could not save draft.', 'error');
      } finally {
        state.admin.busy = false;
      }
    });

    $('upload-form')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      if (state.admin.busy) return;
      const item = collectUploadForm();
      if (!item) return;
      state.admin.busy = true;
      const blobs = state.admin.pendingFiles.map((f) => ({ type: f.type, mime: f.mime, name: f.file.name, blob: f.file }));
      try {
        await publishItemToGitHub(item, blobs);
        $('upload-form').reset();
        resetMakingControls('f');
        clearPendingFiles();
        renderCatalog();
        showToast(`Published "${item.name}" live to Satyanarayan Jewellers!`, 'success');
      } catch (err) {
        showToast(err?.message || 'Upload failed.', 'error');
      } finally {
        state.admin.busy = false;
        setTimeout(() => setUploadProgress(false), 1200);
      }
    });

    const publishAllDrafts = async () => {
      if (state.admin.busy || !state.admin.localItems.length) return;
      state.admin.busy = true;
      let count = 0;
      try {
        const snapshot = state.admin.localItems.slice();
        for (const draft of snapshot) {
          const blobs = (draft.media || [])
            .filter((m) => m && m.blob instanceof Blob)
            .map((m) => ({ type: m.type === 'video' ? 'video' : 'image', mime: m.mime || m.blob.type, name: m.name || '', blob: m.blob }));
          await publishItemToGitHub(draft, blobs);
          await deleteLocalDraft(draft.id);
          state.admin.localItems = state.admin.localItems.filter((x) => x.id !== draft.id);
          count += 1;
        }
        renderCatalog();
        showToast(`Published ${count} draft${count === 1 ? '' : 's'} to the live website!`, 'success');
      } catch (err) {
        showToast(err?.message || 'Stopped publishing drafts due to an error.', 'error');
      } finally {
        state.admin.busy = false;
        setTimeout(() => setUploadProgress(false), 1200);
      }
    };
    $('btn-publish-all-drafts')?.addEventListener('click', publishAllDrafts);
    $('btn-desk-publish-drafts')?.addEventListener('click', () => { switchView('catalog'); publishAllDrafts(); });
    $('btn-reload-catalog')?.addEventListener('click', () => refreshAllCatalog().then(() => showToast('Catalogue refreshed.', 'success')));

    // Catalogue filters & cards
    $('catalog-filters')?.addEventListener('click', (e) => {
      const btn = e.target.closest('[data-cat-filter]');
      if (!btn) return;
      state.admin.filter = btn.dataset.catFilter;
      document.querySelectorAll('[data-cat-filter]').forEach((b) => b.classList.toggle('is-active', b === btn));
      renderCatalog();
    });
    $('catalog-search')?.addEventListener('input', (e) => { state.admin.search = e.target.value; renderCatalog(); });
    $('catalog-sort')?.addEventListener('change', (e) => { state.admin.sort = e.target.value; renderCatalog(); });

    $('catalog-grid')?.addEventListener('click', async (e) => {
      const lb = e.target.closest('[data-open-lb]');
      if (lb) return openLightbox(lb.dataset.openLb, lb.dataset.srcType);

      const edit = e.target.closest('[data-edit-item]');
      if (edit) return openEditModal(edit.dataset.editItem, edit.dataset.srcType);

      const tagBtn = e.target.closest('[data-tag-item]');
      if (tagBtn) return openTagModal(tagBtn.dataset.tagItem, tagBtn.dataset.srcType);

      const billBtn = e.target.closest('[data-bill-item]');
      if (billBtn) {
        const item = findItem(billBtn.dataset.billItem, billBtn.dataset.srcType);
        if (item) addCatalogItemToBill(item);
        return;
      }

      const wa = e.target.closest('[data-wa-item]');
      if (wa) {
        const item = findItem(wa.dataset.waItem, wa.dataset.srcType);
        if (!item) return;
        const msg = `Satyanarayan Jewellers, Cuttack\n${item.name}${item.purity ? ` (${item.purity})` : ''}${item.weight ? ` · ${item.weight}g` : ''}\n${item.price > 0 ? `Price: ${fmtINR(item.price)}` : 'Price on request'}${item.note ? `\n${item.note}` : ''}`;
        window.open(whatsappShareHref(msg), '_blank', 'noopener,noreferrer');
        return;
      }

      const pub = e.target.closest('[data-pub-draft]');
      if (pub && !state.admin.busy) {
        const draft = findItem(pub.dataset.pubDraft, 'local');
        if (!draft) return;
        state.admin.busy = true;
        try {
          const blobs = (draft.media || [])
            .filter((m) => m && m.blob instanceof Blob)
            .map((m) => ({ type: m.type === 'video' ? 'video' : 'image', mime: m.mime || m.blob.type, name: m.name || '', blob: m.blob }));
          await publishItemToGitHub(draft, blobs);
          await deleteLocalDraft(draft.id);
          state.admin.localItems = state.admin.localItems.filter((x) => x.id !== draft.id);
          renderCatalog();
          showToast(`Published "${draft.name}" live!`, 'success');
        } catch (err) {
          showToast(err?.message || 'Publish failed.', 'error');
        } finally {
          state.admin.busy = false;
          setTimeout(() => setUploadProgress(false), 1200);
        }
        return;
      }

      const del = e.target.closest('[data-del-item]');
      if (del && !state.admin.busy) {
        const id = del.dataset.delItem;
        const src = del.dataset.srcType;
        const item = findItem(id, src);
        if (!item) return;
        openConfirm(
          src === 'local' ? 'Delete Local Draft?' : 'Remove Live Jewellery Item?',
          src === 'local'
            ? `Remove local draft "${item.name}" from this device?`
            : `Remove "${item.name}" from the live website catalogue and delete its media from GitHub?`,
          'Delete',
          async () => {
            closeConfirm();
            state.admin.busy = true;
            try {
              if (src === 'local') {
                await deleteLocalDraft(id);
                state.admin.localItems = state.admin.localItems.filter((x) => x.id !== id);
                showToast('Local draft removed.', 'success');
              } else {
                setUploadProgress(true, `Removing "${item.name}"…`, 50);
                await deletePublishedItemFromGitHub(item);
                setUploadProgress(true, 'Removed!', 100);
                showToast(`Removed "${item.name}" from live catalogue.`, 'success');
              }
              renderCatalog();
              logAudit('Deleted item', `${item.name} (${src === 'local' ? 'draft' : 'live'})`);
            } catch (err) {
              showToast(err?.message || 'Delete failed.', 'error');
            } finally {
              state.admin.busy = false;
              setTimeout(() => setUploadProgress(false), 1000);
            }
          }
        );
      }
    });

    // Edit Modal
    const closeEdit = () => closeDialog('edit-modal');
    $('btn-close-edit')?.addEventListener('click', closeEdit);
    $('btn-cancel-edit')?.addEventListener('click', closeEdit);
    $('btn-edit-pick-media')?.addEventListener('click', () => $('edit-media-input')?.click());
    $('btn-edit-record-video')?.addEventListener('click', () => $('edit-video-input')?.click());
    $('edit-media-input')?.addEventListener('change', (e) => { addEditMediaFiles(e.target.files); e.target.value = ''; });
    $('edit-video-input')?.addEventListener('change', (e) => { addEditMediaFiles(e.target.files); e.target.value = ''; });
    $('edit-media-list')?.addEventListener('click', removeEditMedia);
    $('edit-modal')?.addEventListener('click', (e) => { if (e.target.id === 'edit-modal') closeEdit(); });
    $('btn-edit-autoprice')?.addEventListener('click', () => {
      if (!state.prices) return showToast('Waiting for live bullion rates…', 'alert');
      const w = Math.max(0, Number($('edit-weight')?.value) || 0);
      if (!(w > 0)) return showToast('Enter item weight (g) first.', 'alert');
      const est = computeAutoItemPrice({
        category: $('edit-category')?.value || 'Gold',
        purity: ($('edit-purity')?.value || '').trim(),
        weight: w,
        ...readMakingFromForm('edit'),
        includeGst: true
      });
      if (!est) return;
      const editPriceEl = $('edit-price');
      if (editPriceEl) {
        editPriceEl.value = String(est.grandTotal);
        editPriceEl.dataset.basis = 'metal_making_gst';
      }
      showToast(`Filled live ${est.metal} price: ${fmtINR(est.grandTotal)}`, 'success');
    });
    $('edit-price')?.addEventListener('input', (e) => {
      e.currentTarget.dataset.basis = 'metal_making_gst';
    });
    $('edit-form')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      if (state.admin.busy) return;
      const id = $('edit-id').value;
      const src = $('edit-source').value;
      const name = $('edit-name').value.trim();
      if (!name) return showToast('Name cannot be empty.', 'alert');
      const editPriceEl = $('edit-price');
      const price = Math.max(0, Number(editPriceEl?.value) || 0);
      const updated = {
        id,
        name,
        category: $('edit-category').value || 'Gold',
        purity: $('edit-purity').value.trim(),
        weight: Math.max(0, Number($('edit-weight').value) || 0),
        ...readMakingFromForm('edit'),
        price,
        priceBasis: price > 0 ? (editPriceEl?.dataset.basis === 'metal' ? 'metal' : 'metal_making_gst') : '',
        sku: $('edit-sku').value.trim(),
        stockStatus: normalizeStockStatus($('edit-stock').value),
        stockQty: normalizeStockQty($('edit-stock-qty')?.value),
        featured: Boolean($('edit-featured').checked),
        note: $('edit-note').value.trim()
      };
      const btn = $('btn-save-edit');
      state.admin.busy = true;
      btn.disabled = true;
      btn.textContent = 'Saving…';
      try {
        if (src === 'local') {
          const existing = findItem(id, 'local');
          if (!existing) throw new Error('Draft not found.');
          const { kept, mediaAdd } = collectEditMedia();
          const merged = { ...existing, ...updated, media: [...kept, ...mediaAdd] };
          await saveLocalDraft(merged);
          state.admin.localItems = state.admin.localItems.map((x) => (x.id === id ? merged : x));
          showToast('Local draft updated.', 'success');
        } else {
          const { mediaAdd, mediaRemove } = collectEditMedia();
          await updatePublishedItemOnGitHub({ ...updated, mediaAdd, mediaRemove });
          showToast(`Updated "${name}" live on GitHub!`, 'success');
        }
        closeEdit();
        renderCatalog();
      } catch (err) {
        showToast(err?.message || 'Could not save changes.', 'error');
      } finally {
        state.admin.busy = false;
        btn.disabled = false;
        btn.textContent = 'Save Changes';
      }
    });

    // Lightbox & Confirm modals
    const closeLb = () => {
      closeDialog('lightbox-modal');
      if ($('lb-stage')) $('lb-stage').innerHTML = '';
      state.admin.lightboxItem = null;
      revokeLightboxObjectUrls();
    };
    $('btn-close-lb')?.addEventListener('click', closeLb);
    $('lightbox-modal')?.addEventListener('click', (e) => { if (e.target.id === 'lightbox-modal') closeLb(); });
    $('btn-lb-prev')?.addEventListener('click', () => {
      if (!state.admin.lightboxItem) return;
      const n = state.admin.lightboxItem.media.length;
      state.admin.lightboxIdx = (state.admin.lightboxIdx - 1 + n) % n;
      renderLightbox();
    });
    $('btn-lb-next')?.addEventListener('click', () => {
      if (!state.admin.lightboxItem) return;
      const n = state.admin.lightboxItem.media.length;
      state.admin.lightboxIdx = (state.admin.lightboxIdx + 1) % n;
      renderLightbox();
    });
    const closeTag = () => {
      closeDialog('tag-modal');
      state.admin.tagItem = null;
    };
    $('btn-close-tag')?.addEventListener('click', closeTag);
    $('tag-modal')?.addEventListener('click', (e) => { if (e.target.id === 'tag-modal') closeTag(); });
    $('btn-tag-bill')?.addEventListener('click', () => {
      const it = state.admin.tagItem;
      closeTag();
      if (it) addCatalogItemToBill(it);
    });
    $('btn-tag-print')?.addEventListener('click', () => {
      if (!state.admin.tagItem) return;
      printHtmlInSlipSheet(`<div style="display:flex;justify-content:center;padding:1rem;">${buildTagCardHtml(state.admin.tagItem)}</div>`);
    });

    $('btn-confirm-cancel')?.addEventListener('click', closeConfirm);
    $('confirm-modal')?.addEventListener('click', (e) => { if (e.target.id === 'confirm-modal') closeConfirm(); });
    $('btn-confirm-ok')?.addEventListener('click', () => { if (typeof confirmCallback === 'function') confirmCallback(); });
    document.addEventListener('keydown', (e) => {
      if (e.key === 'Escape') {
        const stack = openDialogStack();
        if (!stack.length) return;
        // Unwind one dialog per Escape press so nested dialogs close in the right order.
        const top = stack[stack.length - 1].id;
        if (top === 'confirm-modal') closeConfirm();
        else if (top === 'edit-modal') closeEdit();
        else if (top === 'lightbox-modal') closeLb();
        else if (top === 'tag-modal') closeTag();
        return;
      }
      if (e.key === 'Tab') trapDialogFocus(e);
    });

    // Exchanges
    $('ex-search')?.addEventListener('input', (e) => { state.exchanges.search = e.target.value; renderExchangeComparison(); });
    document.querySelectorAll('[data-ex-metal]').forEach((btn) => {
      btn.addEventListener('click', () => {
        state.exchanges.metal = btn.dataset.exMetal;
        document.querySelectorAll('[data-ex-metal]').forEach((b) => b.classList.toggle('is-active', b === btn));
        renderExchangeComparison();
      });
    });
    $('ex-sort')?.addEventListener('change', (e) => { state.exchanges.sortBy = e.target.value; renderExchangeComparison(); });
    $('btn-refresh-exchanges')?.addEventListener('click', () => { renderExchangeComparison(); showToast('Exchange table refreshed.', 'success'); });

    // Accuracy
    $('acc-metal')?.addEventListener('change', (e) => {
      state.accuracy.metal = e.target.value;
      state.accuracy.feeds = [];
      renderMarketAccuracy();
      fetchMarketAccuracy(false).then(renderMarketAccuracy);
    });
    $('btn-refresh-acc')?.addEventListener('click', () => fetchMarketAccuracy(true).then(renderMarketAccuracy));
    $('btn-calibrate')?.addEventListener('click', () => {
      const res = auditPriceParity();
      if (!res) return;
      const dir = res.variancePct > 0 ? 'above' : res.variancePct < 0 ? 'below' : 'level with';
      showToast(
        `${res.metal === 'gold' ? 'Gold' : 'Silver'} board is ${dir} live consensus by ` +
        `${Math.abs(res.variancePct).toFixed(2)}%. Board prices are never nudged — they match the Customer PWA exactly.`,
        res.variancePct === 0 ? 'success' : 'info'
      );
    });

    // Calculators
    ['calc-metal', 'calc-weight', 'calc-unit', 'calc-making', 'calc-making-type', 'calc-gst',
      'excalc-purity', 'excalc-weight', 'excalc-stone', 'excalc-newbill', 'excalc-hallmark']
      .forEach((id) => {
        $(id)?.addEventListener('input', updateCalculators);
        $(id)?.addEventListener('change', updateCalculators);
      });
    $('btn-excalc-gold')?.addEventListener('click', () => {
      state.exCalcMetal = 'gold';
      $('btn-excalc-gold').classList.add('is-active');
      $('btn-excalc-silver').classList.remove('is-active');
      $('excalc-purity').value = '91.6';
      $('excalc-hallmark').checked = true;
      updateCalculators();
    });
    $('btn-excalc-silver')?.addEventListener('click', () => {
      state.exCalcMetal = 'silver';
      $('btn-excalc-silver').classList.add('is-active');
      $('btn-excalc-gold').classList.remove('is-active');
      $('excalc-purity').value = '92.5';
      $('excalc-hallmark').checked = false;
      updateCalculators();
    });

    const buildQuoteText = () => {
      const q = computeQuoteMath({
        metal: $('calc-metal').value,
        weight: $('calc-weight').value,
        unit: $('calc-unit').value,
        makingVal: $('calc-making').value,
        makingType: $('calc-making-type').value,
        includeGst: Boolean($('calc-gst').checked)
      });
      if (!q) return '';
      const label = $('calc-metal').selectedOptions[0]?.textContent || $('calc-metal').value;
      return [
        'Satyanarayan Jewellers, Cuttack — Counter Estimate',
        `Item: ${label} · ${q.grams.toFixed(2)} g`,
        `Metal Value: ${fmtINR(q.baseValue)}`,
        `Making (${q.makingLabel}): ${fmtINR(q.makingCharges)}`,
        `GST (${q.gstAmount > 0 ? `${q.gstPct}%` : 'Excluded'}): ${fmtINR(q.gstAmount)}`,
        `Estimated Total: ${fmtINR(q.grandTotal)}`,
        `GSTIN: ${SHOP_GSTIN}`
      ].join('\n');
    };
    $('btn-copy-quote')?.addEventListener('click', async () => {
      const t = buildQuoteText();
      if (!t) return;
      try { await navigator.clipboard.writeText(t); showToast('Counter quote copied.', 'success'); } catch { /* ignore */ }
    });
    $('btn-wa-quote')?.addEventListener('click', () => {
      const t = buildQuoteText();
      if (!t) return;
      window.open(whatsappShareHref(t), '_blank', 'noopener,noreferrer');
    });

    // GST Estimate & Bill Slip Maker
    ['bill-doc-type', 'bill-number', 'bill-cust-name', 'bill-cust-phone',
      'bill-old-exchange', 'bill-discount', 'bill-advance', 'bill-notes', 'bill-include-gst']
      .forEach((id) => {
        $(id)?.addEventListener('input', renderBillSlip);
        $(id)?.addEventListener('change', renderBillSlip);
      });

    $('bill-pick-catalog')?.addEventListener('change', (e) => {
      const id = e.target.value;
      if (!id) return;
      const item = findItem(id, 'published') || findItem(id, 'local');
      e.target.value = '';
      if (!item) return;
      if ($('bill-item-desc')) $('bill-item-desc').value = item.name || '';
      if ($('bill-item-metal')) $('bill-item-metal').value = inferMetalCode(item.category, item.purity);
      if ($('bill-item-huid')) $('bill-item-huid').value = item.sku || '';
      if (Number(item.weight) > 0) {
        const mk = resolveItemMaking(item);
        if ($('bill-item-weight')) $('bill-item-weight').value = String(item.weight);
        if ($('bill-item-making')) $('bill-item-making').value = String(mk.makingType === 'per_g' ? mk.makingPerGram : (mk.makingPct > 0 ? mk.makingPct : 10));
        if ($('bill-item-making-type')) $('bill-item-making-type').value = mk.makingType;
      } else {
        if ($('bill-item-weight')) $('bill-item-weight').value = '0';
        const gstPct = statutoryRatesFor(item.category === 'Silver' ? 'silver' : 'gold').gstPct;
        const preGstFlat = Number(item.price) > 0 ? Math.round(Number(item.price) / (1 + gstPct / 100)) : 0;
        if ($('bill-item-making')) $('bill-item-making').value = String(preGstFlat);
        if ($('bill-item-making-type')) $('bill-item-making-type').value = 'flat';
      }
      showToast(`Loaded "${item.name}" into item builder.`, 'info');
    });

    $('btn-bill-add-line')?.addEventListener('click', () => {
      const desc = ($('bill-item-desc')?.value || '').trim();
      const w = Math.max(0, Number($('bill-item-weight')?.value) || 0);
      const mt = $('bill-item-making-type')?.value || 'pct';
      if (!desc) return showToast('Enter an item description.', 'alert');
      if (!(w > 0) && mt !== 'flat') return showToast('Enter net weight in grams (or choose Flat ₹ making).', 'alert');
      state.bill.lines.push({
        id: `bl-${Date.now()}-${Math.random().toString(36).slice(2, 5)}`,
        desc,
        metal: $('bill-item-metal')?.value || '22K',
        huid: ($('bill-item-huid')?.value || '').trim().toUpperCase(),
        weight: w,
        ratePerGram: Math.max(0, Number($('bill-item-rate')?.value) || 0),
        makingVal: Math.max(0, Number($('bill-item-making')?.value) || 0),
        makingType: mt
      });
      if ($('bill-item-desc')) $('bill-item-desc').value = '';
      if ($('bill-item-huid')) $('bill-item-huid').value = '';
      if ($('bill-item-rate')) $('bill-item-rate').value = '';
      renderBillSlip();
    });

    $('bill-lines-list')?.addEventListener('click', (e) => {
      const btn = e.target.closest('[data-del-bill-line]');
      if (!btn) return;
      state.bill.lines = state.bill.lines.filter((l) => l.id !== btn.dataset.delBillLine);
      renderBillSlip();
    });

    $('btn-bill-pull-ex')?.addEventListener('click', () => {
      const ex = computeOldExchangeMath({
        metal: state.exCalcMetal,
        purity: $('excalc-purity')?.value,
        weight: $('excalc-weight')?.value,
        stone: $('excalc-stone')?.value,
        hallmarked: Boolean($('excalc-hallmark')?.checked),
        newBill: 0
      });
      if (!ex || !(ex.netValue > 0)) return showToast('Calculate Old Gold/Silver value first in Counter Calculators.', 'alert');
      const credit = Math.round(ex.netValue);
      if ($('bill-old-exchange')) $('bill-old-exchange').value = String(credit);
      renderBillSlip();
      showToast(`Pulled old metal credit: ${fmtINR(credit)}`, 'success');
    });

    $('btn-bill-reset')?.addEventListener('click', () => {
      state.bill.lines = [];
      state.bill.billNo = nextBillNumber(true);
      if ($('bill-number')) $('bill-number').value = state.bill.billNo;
      if ($('bill-cust-name')) $('bill-cust-name').value = '';
      if ($('bill-cust-phone')) $('bill-cust-phone').value = '';
      if ($('bill-old-exchange')) $('bill-old-exchange').value = '0';
      if ($('bill-discount')) $('bill-discount').value = '0';
      if ($('bill-advance')) $('bill-advance').value = '0';
      if ($('bill-notes')) $('bill-notes').value = '';
      renderBillSlip();
      showToast(`Started fresh slip ${state.bill.billNo}.`, 'info');
    });

    $('btn-bill-print')?.addEventListener('click', () => {
      syncBillMetaFromInputs();
      const totals = computeBillTotals(state.bill);
      printHtmlInSlipSheet(`<div class="bill-preview-paper" style="max-width:44rem;margin:0 auto;">${renderBillSlipHtml(state.bill, totals)}</div>`);
    });

    $('btn-bill-wa')?.addEventListener('click', () => {
      syncBillMetaFromInputs();
      const text = buildBillShareText(state.bill);
      const rawDigits = (state.bill.customerPhone || '').replace(/\D/g, '');
      const waPhone = rawDigits.length === 10 ? `91${rawDigits}` : rawDigits;
      const base = waPhone.length >= 10 ? `https://wa.me/${waPhone}` : 'https://wa.me/';
      window.open(`${base}?text=${encodeURIComponent(text)}`, '_blank', 'noopener,noreferrer');
    });

    $('btn-bill-copy')?.addEventListener('click', async () => {
      syncBillMetaFromInputs();
      const text = buildBillShareText(state.bill);
      try {
        await navigator.clipboard.writeText(text);
        showToast('Bill slip summary copied to clipboard.', 'success');
      } catch {
        showToast('Clipboard unavailable on this browser.', 'alert');
      }
    });

    // Customer Orders & Advance Rate-Lock Book
    $('btn-ord-lock-live')?.addEventListener('click', () => {
      if (!state.prices) return showToast('Waiting for live bullion rates…', 'alert');
      const metal = $('ord-metal')?.value || '22K';
      const map = {
        '24K': state.prices.gold999ExGstGram,
        '22K': state.prices.gold916ExGstGram,
        '18K': state.prices.gold18ExGstGram,
        S999: state.prices.silver999ExGstGram,
        S925: state.prices.silver925ExGstGram
      };
      const rate = Math.round(map[metal] || state.prices.gold916ExGstGram || 0);
      if ($('ord-locked-rate')) $('ord-locked-rate').value = String(rate);
      showToast(`Locked ${metal} rate at ${fmtINR(rate)}/g.`, 'success');
    });

    $('order-form')?.addEventListener('submit', (e) => {
      e.preventDefault();
      const rec = sanitizeOrderRecord({
        customerName: $('ord-name')?.value,
        phone: $('ord-phone')?.value,
        item: $('ord-item')?.value,
        metal: $('ord-metal')?.value,
        weight: $('ord-weight')?.value,
        lockedRate: $('ord-locked-rate')?.value,
        advance: $('ord-advance')?.value,
        dueDate: $('ord-due')?.value,
        status: $('ord-status')?.value,
        note: $('ord-note')?.value
      });
      if (!rec) return showToast('Enter customer name and jewellery item.', 'alert');
      state.orders.items.unshift(rec);
      persistOrderBook();
      $('order-form').reset();
      renderOrderBook();
      showToast(`Saved order for ${rec.customerName}.`, 'success');
    });

    $('ord-filters')?.addEventListener('click', (e) => {
      const btn = e.target.closest('[data-ord-filter]');
      if (!btn) return;
      state.orders.filter = btn.dataset.ordFilter;
      document.querySelectorAll('[data-ord-filter]').forEach((b) => b.classList.toggle('is-active', b === btn));
      renderOrderBook();
    });

    $('ord-list')?.addEventListener('change', (e) => {
      const sel = e.target.closest('[data-ord-status]');
      if (!sel) return;
      const target = state.orders.items.find((o) => o.id === sel.dataset.ordStatus);
      if (!target) return;
      target.status = sel.value;
      persistOrderBook();
      renderOrderBook();
      showToast(`Order marked "${target.status}".`, 'success');
    });

    $('ord-list')?.addEventListener('click', (e) => {
      const waBtn = e.target.closest('[data-ord-wa]');
      if (waBtn) {
        const ord = state.orders.items.find((o) => o.id === waBtn.dataset.ordWa);
        if (!ord) return;
        const txt = buildOrderWhatsAppText(ord);
        const digits = (ord.phone || '').replace(/\D/g, '');
        const waPhone = digits.length === 10 ? `91${digits}` : digits;
        const base = waPhone.length >= 10 ? `https://wa.me/${waPhone}` : 'https://wa.me/';
        window.open(`${base}?text=${encodeURIComponent(txt)}`, '_blank', 'noopener,noreferrer');
        return;
      }

      const billBtn = e.target.closest('[data-ord-to-bill]');
      if (billBtn) {
        const ord = state.orders.items.find((o) => o.id === billBtn.dataset.ordToBill);
        if (!ord) return;
        state.bill.customerName = ord.customerName;
        state.bill.customerPhone = ord.phone || '';
        state.bill.advance = Number(ord.advance) || 0;
        if ($('bill-cust-name')) $('bill-cust-name').value = ord.customerName;
        if ($('bill-cust-phone')) $('bill-cust-phone').value = ord.phone || '';
        if ($('bill-advance')) $('bill-advance').value = String(ord.advance || 0);
        const ordWeight = Number(ord.weight) || 0;
        if (ordWeight > 0) {
          state.bill.lines.push({
            id: `bl-${Date.now()}`,
            desc: ord.item,
            metal: ord.metal,
            huid: '',
            weight: ordWeight,
            ratePerGram: Number(ord.lockedRate) || 0,
            makingVal: 10,
            makingType: 'pct'
          });
          switchSubtab('bill');
          showToast(`Loaded ${ord.customerName}'s order & advance into GST Bill Slip.`, 'success');
        } else {
          if ($('bill-item-desc')) $('bill-item-desc').value = ord.item;
          if ($('bill-item-metal')) $('bill-item-metal').value = ord.metal || '22K';
          if ($('bill-item-weight')) $('bill-item-weight').value = '';
          if ($('bill-item-rate')) $('bill-item-rate').value = ord.lockedRate > 0 ? String(ord.lockedRate) : '';
          switchSubtab('bill');
          $('bill-item-weight')?.focus();
          showToast(`Loaded ${ord.customerName}'s details — enter finished net weight (g) and click Add.`, 'info');
        }
        return;
      }

      const delBtn = e.target.closest('[data-ord-del]');
      if (delBtn) {
        const ord = state.orders.items.find((o) => o.id === delBtn.dataset.ordDel);
        if (!ord) return;
        openConfirm('Delete Order Entry?', `Remove order "${ord.item}" for ${ord.customerName} from this device?`, 'Delete', () => {
          closeConfirm();
          state.orders.items = state.orders.items.filter((o) => o.id !== ord.id);
          persistOrderBook();
          renderOrderBook();
          showToast('Order removed.', 'info');
        });
      }
    });

    $('btn-ord-export')?.addEventListener('click', () => {
      if (!state.orders.items.length) return showToast('No orders recorded yet.', 'alert');
      downloadTextFile(`sj-customer-orders-${todayIstIso()}.json`, `${JSON.stringify(state.orders.items, null, 2)}\n`, 'application/json;charset=utf-8');
      showToast('Exported customer orders JSON.', 'success');
    });

    // Statutory & Retail Spread Publisher
    const syncNoteInputFor = (metal) => {
      const spreadId = metal === 'silver' ? 'st-silver-spread' : 'st-gold-spread';
      const noteId = metal === 'silver' ? 'st-silver-note' : 'st-gold-note';
      const spreadVal = Number($(spreadId)?.value);
      const noteEl = $(noteId);
      if (noteEl && Number.isFinite(spreadVal)) {
        noteEl.value = syncStatutorySpreadNote(noteEl.value, spreadVal);
      }
    };
    ['st-gold-duty', 'st-gold-gst', 'st-gold-spread', 'st-gold-buy-spread', 'st-gold-eff', 'st-gold-ver', 'st-gold-note',
      'st-silver-duty', 'st-silver-gst', 'st-silver-spread', 'st-silver-buy-spread', 'st-silver-eff', 'st-silver-ver', 'st-silver-note']
      .forEach((id) => $(id)?.addEventListener('input', () => {
        if (id === 'st-gold-spread') syncNoteInputFor('gold');
        else if (id === 'st-silver-spread') syncNoteInputFor('silver');
        renderStatutoryPreview();
      }));
    $('btn-st-preset-cuttack')?.addEventListener('click', () => {
      if ($('st-gold-spread')) $('st-gold-spread').value = '1.6';
      if ($('st-silver-spread')) $('st-silver-spread').value = '1.55';
      if ($('st-gold-buy-spread')) $('st-gold-buy-spread').value = '0';
      if ($('st-silver-buy-spread')) $('st-silver-buy-spread').value = '0';
      syncNoteInputFor('gold');
      syncNoteInputFor('silver');
      renderStatutoryPreview();
      showToast('Loaded Cuttack board spread (Ask +1.6% Au / +1.55% Ag, Bid 0%). Click Publish to save.', 'info');
    });
    $('btn-st-preset-parity')?.addEventListener('click', () => {
      if ($('st-gold-spread')) $('st-gold-spread').value = '0';
      if ($('st-silver-spread')) $('st-silver-spread').value = '0';
      if ($('st-gold-buy-spread')) $('st-gold-buy-spread').value = '0';
      if ($('st-silver-buy-spread')) $('st-silver-buy-spread').value = '0';
      syncNoteInputFor('gold');
      syncNoteInputFor('silver');
      renderStatutoryPreview();
      showToast('Loaded IBJA landed parity (0% ask/bid spread on Gold & Silver). Click Publish to save.', 'info');
    });
    $('btn-reload-statutory')?.addEventListener('click', () => loadStatutoryRates(true).then(() => showToast('Reloaded catalog/statutory-rates.json.', 'success')));
    $('btn-st-mark-today')?.addEventListener('click', () => {
      const today = todayIstIso();
      if ($('st-gold-ver')) $('st-gold-ver').value = today;
      if ($('st-silver-ver')) $('st-silver-ver').value = today;
      renderStatutoryPreview();
      showToast(`Stamped verified date to ${today}. Click Publish to save.`, 'info');
    });
    $('statutory-form')?.addEventListener('submit', (e) => { e.preventDefault(); publishStatutoryRatesToGitHub(); });

    // PWA Install, SW Update & Cache Controls
    ['btn-install-header', 'btn-install-settings', 'btn-install-auth'].forEach((id) => {
      $(id)?.addEventListener('click', triggerPwaInstall);
    });
    $('btn-sw-reload')?.addEventListener('click', () => {
      if (state.pwa.waitingWorker) state.pwa.waitingWorker.postMessage({ type: 'SKIP_WAITING' });
      else window.location.reload();
    });
    $('btn-check-sw-update')?.addEventListener('click', async () => {
      if (!state.pwa.swReg) return showToast('Service worker is not active in this environment.', 'info');
      await state.pwa.swReg.update().catch(() => {});
      showToast('Checked for Admin PWA updates.', 'success');
    });
    $('btn-sec-clear-cache')?.addEventListener('click', () => {
      lsRemove(STORAGE_KEYS.lastRates);
      lsRemove(STORAGE_KEYS.statutoryRates);
      showToast('Local rate cache cleared. Syncing fresh rates…', 'success');
      loadStatutoryRates(true);
      syncMetalsRest(true);
    });

    window.addEventListener('beforeinstallprompt', (e) => {
      e.preventDefault();
      state.pwa.deferredPrompt = e;
      updateInstallUI();
    });
    window.addEventListener('appinstalled', () => {
      state.pwa.deferredPrompt = null;
      updateInstallUI();
      showToast('SJ Admin Desk installed!', 'success');
    });
    window.addEventListener('online', () => {
      renderLiveStatusBadge();
      updateDiagnostics();
      if (state.admin.unlocked) {
        if (state.admin.offlineSession && state.admin.token) {
          verifyGitHubToken(state.admin.token).then((v) => {
            state.admin.offlineSession = false;
            saveVerifiedMeta(v.token, v.login);
            unlockWorkspace({ token: v.token, login: v.login, offline: false });
            showToast('Back online · GitHub admin session verified.', 'success');
          }).catch((err) => {
            if (err && err.authError) {
              lockWorkspace(true);
              showToast(err.message || 'Admin token revoked or invalid. Please sign in again.', 'error');
            }
          });
        }
        connectLiveWebSockets();
        syncMetalsRest(false);
      }
    });
    window.addEventListener('offline', () => {
      renderLiveStatusBadge();
      updateDiagnostics();
    });
    window.addEventListener('hashchange', () => {
      if (!state.admin.unlocked) return;
      const hash = (location.hash || '').replace(/^#/, '').toLowerCase();
      if (['desk', 'catalog', 'exchanges', 'accuracy', 'settings'].includes(hash)) {
        switchView(hash);
      }
    });
    window.addEventListener('storage', (ev) => {
      if (!state.admin.unlocked) return;
      if (ev.key === STORAGE_KEYS.customerRates || ev.key === STORAGE_KEYS.lastRates) {
        renderParityCard();
      } else if (ev.key === STORAGE_KEYS.city && ev.newValue && CITIES[ev.newValue] && ev.newValue !== state.cityId) {
        state.cityId = ev.newValue;
        const sel = $('desk-city');
        if (sel) sel.value = state.cityId;
        repriceAndRender(false);
      }
    });
    document.addEventListener('visibilitychange', () => {
      if (document.hidden) {
        clearTimeout(state.live.fxTimer);
        disconnectLiveWebSockets();
      } else if (state.admin.unlocked) {
        scheduleFxHeartbeat();
        connectLiveWebSockets();
        syncMetalsRest(false);
      }
    });
  }

  // Expose pure helpers for automated unit tests without affecting browser behavior.
  if (typeof globalThis !== 'undefined') {
    globalThis.__ADMIN_PWA_API__ = {
      ADMIN_APP_VERSION,
      computeCityPrices,
      computeExchangeRows,
      computeQuoteMath,
      computeOldExchangeMath,
      buildRatesShareText,
      sanitizeCatalogMediaUrl,
      toAdminMediaSrc,
      sanitizeStatutoryPayload,
      syncStatutorySpreadNote,
      validateStatutoryDraft,
      computeCustomerParity,
      parityIsAlarmed,
      readCachedRates,
      readCustomerRatesSnapshot,
      cityFromStorage,
      statutoryRatesFor,
      retailPremiumMultiplier,
      formatSpreadPct,
      statutoryLabel,
      statutoryIsStale,
      verifyGitHubToken,
      acceptSpot,
      isGlobalSpotOpen,
      calibrateWsBasis,
      applyWsTick,
      disconnectLiveWebSockets,
      validateUsdInr,
      tokenFingerprint,
      todayIstIso,
      refreshLiveFx,
      inferMetalCode,
      normalizeStockStatus,
      stockStatusLabel,
      normalizeMakingType,
      normalizeMakingPerGram,
      resolveItemMaking,
      itemMakingValue,
      itemMakingLabel,
      computeAutoItemPrice,
      computeBillTotals,
      buildBillShareText,
      sanitizeOrderRecord,
      buildOrderWhatsAppText,
      catalogItemsToCsv,
      generateQrSvg,
      normalizeStockQty,
      isLowStockItem,
      computeInventoryHealth,
      sanitizeAuditEntry,
      auditEntriesToCsv,
      sanitizeBackupDraft,
      validateBackupPayload,
      buildBackupPayload,
      renderBackupCard,
      fmtTime,
      buildInventoryPrintHtml,
      whatsappShareHref,
      PROFILE_FIELD_LABELS,
      currentTheme,
      applyTheme,
      ADMIN_THEME_KEY,
      THEME_META_COLORS,
      state
    };
  }

  if (typeof document !== 'undefined') {
    document.querySelectorAll('[data-admin-version]').forEach((el) => {
      el.textContent = ADMIN_APP_VERSION;
    });
    initTheme();
    bindEvents();
    registerAdminServiceWorker();
    updateInstallUI();
    tryAutoRestoreSession();
  }
})();
