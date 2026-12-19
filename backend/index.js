const express = require('express');
const cors = require('cors');
require('dotenv').config();
const { createClient } = require('@supabase/supabase-js');
const compression = require('compression');
const NodeCache = require('node-cache');

const app = express();
const cache = new NodeCache({ stdTTL: 15 }); // Cache for 15 seconds

const flushCache = () => cache.flushAll();

const activePromises = new Map();
async function coalesceRequest(key, fn) {
  if (activePromises.has(key)) {
    return activePromises.get(key);
  }
  const promise = fn().finally(() => activePromises.delete(key));
  activePromises.set(key, promise);
  return promise;
}

const cacheMiddleware = (duration = 15) => (req, res, next) => {
  if (req.method !== 'GET') return next();
  const key = req.originalUrl;
  const cachedResponse = cache.get(key);
  if (cachedResponse) {
    return res.json(cachedResponse);
  } else {
    res.sendResponse = res.json;
    res.json = (body) => {
      if (res.statusCode >= 200 && res.statusCode < 300) {
        cache.set(key, body, duration);
      }
      res.sendResponse(body);
    };
    next();
  }
};

app.use(compression());
const allowedOrigins = [
  process.env.ALLOWED_ORIGIN,
  'https://maneger-cantroll.vercel.app',
  'http://localhost:5173',
  'http://localhost:5174',
  'http://localhost:5175',
  'http://localhost:5176'
].filter(Boolean);

app.use(cors({
  origin: (origin, callback) => {
    // Allow requests with no origin (like mobile apps or curl requests)
    if (!origin) return callback(null, true);
    if (allowedOrigins.indexOf(origin) !== -1 || allowedOrigins.includes('*')) {
      callback(null, true);
    } else {
      callback(new Error('Not allowed by CORS'));
    }
  },
  methods: ['GET', 'POST', 'PUT', 'DELETE', 'OPTIONS'],
  allowedHeaders: ['Content-Type', 'Authorization']
}));
app.use(express.json());

// Global cache invalidation on successful mutations
app.use((req, res, next) => {
  res.on('finish', () => {
    if (['POST', 'PUT', 'DELETE', 'PATCH'].includes(req.method) && res.statusCode >= 200 && res.statusCode < 300) {
      flushCache();
    }
  });
  next();
});
const PORT = process.env.PORT || 5001;

const supabase = createClient(process.env.SUPABASE_URL, process.env.SUPABASE_SERVICE_ROLE_KEY);

app.get('/api/health', (req, res) => {
  res.json({ status: 'OK', message: 'Manager Control Backend is running' });
});

app.post('/api/login', async (req, res) => {
  const { staffId, password, role } = req.body;
  console.log('Login attempt:', { staffId, role });

  if (!staffId || !password) {
    return res.status(400).json({ message: 'Staff ID and password are required' });
  }

  // Strictly check for Manager role as requested by user
  if (role !== 'Manager') {
    return res.status(403).json({ message: 'Access denied. Managers only.' });
  }

  try {
    // Strictly verify credentials against the Supabase staff table
    // Using eq with uppercase for fast case-normalized matching
    const { data: user, error: dbError } = await supabase
      .from('staff')
      .select('*')
      .eq('staff_id', String(staffId || '').trim().toUpperCase())
      .eq('password', String(password || '').trim())
      .eq('role', 'Manager')
      .single();

    if (dbError || !user) {
      console.warn('Login failed for:', staffId);

      // Diagnostic: Check if user exists with ANY role
      const { data: anyUser } = await supabase
        .from('staff')
        .select('role, staff_id')
        .eq('staff_id', String(staffId || '').trim().toUpperCase())
        .eq('password', String(password || '').trim())
        .single();

      if (anyUser) {
        console.log(`User ${staffId} found but has role: ${anyUser.role}. Expected: Manager`);
      } else {
        console.log(`User ${staffId} not found with provided password.`);
      }

      if (dbError) console.error('Database Error:', dbError.message);
      return res.status(401).json({ message: 'Invalid Manager credentials' });
    }

    return res.status(200).json({
      message: 'Login successful',
      role: user.role,
      staffId: user.staff_id,
      name: user.name,
      branch: user.branch
    });
  } catch (error) {
    console.error('Login error:', error);
    res.status(500).json({ message: 'Server error during login' });
  }
});

// Reusable helper to fetch all records by handling PostgREST default limit (1000) through range pagination
async function fetchAll(queryFn) {
  let allData = [];
  let offset = 0;
  const limit = 1000;
  let hasMore = true;

  while (hasMore) {
    const { data, error } = await queryFn().range(offset, offset + limit - 1);
    if (error) throw error;
    if (data && data.length > 0) {
      allData = allData.concat(data);
      offset += limit;
      if (data.length < limit) {
        hasMore = false;
      }
    } else {
      hasMore = false;
    }
  }
  return allData;
}

// Utility: Calculate dynamic ₹20/day late penalty (same logic as Collection Control)
const getPenalty = (scheduledDate, scheduleStatus) => {
  const cleanStatus = scheduleStatus ? String(scheduleStatus).trim() : '';
  if (cleanStatus === 'Paid' || cleanStatus === 'Verified' || cleanStatus === 'Received' || cleanStatus === 'Partial') return 0;
  const todayStr = new Date().toISOString().split('T')[0];
  const diffTime = new Date(todayStr) - new Date(scheduledDate);
  const diffDays = Math.floor(diffTime / (1000 * 60 * 60 * 24));
  return diffDays > 0 ? diffDays * 20 : 0;
};

// Shared Foreclosure & IST helpers
const COLLECTION_API_URL = (process.env.COLLECTION_API_URL || 'https://calloction.onrender.com').replace(/\/$/, '');
const FORECLOSURE_STORAGE_BUCKET = 'loan-foreclosures';
const FORECLOSURE_STORAGE_FILE = 'records.json';

const getIstDateStr = (d = new Date()) => {
  const dt = d instanceof Date ? d : new Date(d);
  if (Number.isNaN(dt.getTime())) return '';
  return new Date(dt.getTime() + 330 * 60000).toISOString().split('T')[0];
};

const isMissingTableOrColError = (err) => {
  const msg = String(err?.message || err || '');
  return /relation|does not exist|schema cache|Could not find the table|column/i.test(msg);
};

const parseWaiverPctFromPlanName = (planName) => {
  const match = String(planName || '').match(/(\d+(?:\.\d+)?)\s*%\s*waiver/i);
  return match ? Number(match[1]) || 0 : 0;
};

const isForeclosedSchedule = (s, foreclosureByLoanId = null) => {
  if (!s) return false;
  if (String(s.plan_name || '').trim().toUpperCase().startsWith('FORECLOSED')) return true;
  if (foreclosureByLoanId && s.loan_id != null) {
    const fc = foreclosureByLoanId[String(s.loan_id)];
    if (fc && Array.isArray(fc.foreclosed_week_numbers) && s.week_number != null) {
      return fc.foreclosed_week_numbers.map(Number).includes(Number(s.week_number));
    }
  }
  return false;
};

function parseWeekNumbers(val) {
  if (Array.isArray(val)) return val.map(Number).filter(n => Number.isFinite(n)).sort((a, b) => a - b);
  if (typeof val === 'string') {
    try {
      const parsed = JSON.parse(val);
      if (Array.isArray(parsed)) return parsed.map(Number).filter(n => Number.isFinite(n)).sort((a, b) => a - b);
    } catch (_) {
      return [];
    }
  }
  return [];
}

function normalizeForeclosureRecord(r = {}) {
  const weekNums = parseWeekNumbers(r.foreclosed_week_numbers);
  const remainingEmiGross = Number(r.remaining_emi_gross) || 0;
  const excludedSavingAmount = Number(r.excluded_saving_amount) || 0;
  const latePenaltyAmount = Number(r.late_penalty_amount) || 0;
  const grossSettlementAmount = Number(r.gross_settlement_amount) || (remainingEmiGross + latePenaltyAmount);
  const waiverPercentage = Number(r.waiver_percentage) || 0;
  const waiverAmount = Number(r.waiver_amount) || 0;
  const netSettlementPaid = Number(r.net_settlement_paid) || 0;
  const existingSavingBalance = Number(r.existing_saving_balance) || 0;
  const foreclosedAt = r.foreclosed_at || r.created_at || null;

  return {
    id: r.id || null,
    loan_id: Number(r.loan_id) || null,
    member_id: r.member_id ? Number(r.member_id) : null,
    member_no: r.member_no || (r.member_id ? `LN-${r.member_id}` : r.loan_id ? `LN-${r.loan_id}` : null),
    member_name: r.member_name || 'Unknown Member',
    center_id: r.center_id ? Number(r.center_id) : null,
    center_name: r.center_name || 'Unknown Center',
    amount_sanctioned: Number(r.amount_sanctioned) || 0,
    scheme_name: r.scheme_name || '',
    is_saving_plan: Boolean(r.is_saving_plan) || String(r.scheme_name || '').toLowerCase().includes('saving'),
    total_weeks: Number(r.total_weeks) || 0,
    paid_weeks_before: Number(r.paid_weeks_before) || 0,
    foreclosed_weeks_count: Number(r.foreclosed_weeks_count) || weekNums.length,
    foreclosed_week_numbers: weekNums,
    remaining_emi_gross: remainingEmiGross,
    excluded_saving_amount: excludedSavingAmount,
    late_penalty_amount: latePenaltyAmount,
    gross_settlement_amount: grossSettlementAmount,
    waiver_percentage: waiverPercentage,
    waiver_amount: waiverAmount,
    net_settlement_paid: netSettlementPaid,
    existing_saving_balance: existingSavingBalance,
    payment_mode: r.payment_mode || 'Cash',
    remarks: r.remarks || null,
    foreclosed_by_staff_id: r.foreclosed_by_staff_id || null,
    foreclosed_by_name: r.foreclosed_by_name || null,
    foreclosed_at: foreclosedAt,
    foreclosed_date_ist: foreclosedAt ? getIstDateStr(new Date(foreclosedAt)) : null,
    manager_status: String(r.manager_status || 'PENDING_VERIFICATION').toUpperCase(),
    verified_by: r.verified_by || null,
    verified_by_name: r.verified_by_name || null,
    verified_at: r.verified_at || null,
    manager_remarks: r.manager_remarks || null,
    created_at: r.created_at || foreclosedAt || null
  };
}

function buildForeclosuresSummary(records = []) {
  const totalCount = records.length;
  const pendingCount = records.filter(r => r.manager_status !== 'VERIFIED').length;
  const verifiedCount = records.filter(r => r.manager_status === 'VERIFIED').length;
  const totalEmiGross = records.reduce((s, r) => s + (Number(r.remaining_emi_gross) || 0), 0);
  const totalExcludedSaving = records.reduce((s, r) => s + (Number(r.excluded_saving_amount) || 0), 0);
  const totalLatePenalty = records.reduce((s, r) => s + (Number(r.late_penalty_amount) || 0), 0);
  const totalGrossSettlement = records.reduce((s, r) => s + (Number(r.gross_settlement_amount) || 0), 0);
  const totalWaiverAmount = records.reduce((s, r) => s + (Number(r.waiver_amount) || 0), 0);
  const totalNetCollected = records.reduce((s, r) => s + (Number(r.net_settlement_paid) || 0), 0);
  const totalExistingSavingBalance = records.reduce((s, r) => s + (Number(r.existing_saving_balance) || 0), 0);
  const waivedRecords = records.filter(r => (Number(r.waiver_percentage) || 0) > 0);
  const avgWaiverPercentage = totalCount > 0
    ? Number((records.reduce((s, r) => s + (Number(r.waiver_percentage) || 0), 0) / totalCount).toFixed(1))
    : 0;

  return {
    totalCount,
    pendingCount,
    verifiedCount,
    waivedCount: waivedRecords.length,
    totalEmiGross,
    totalExcludedSaving,
    totalLatePenalty,
    totalGrossSettlement,
    totalWaiverAmount,
    avgWaiverPercentage,
    totalNetCollected,
    totalExistingSavingBalance
  };
}

async function readForeclosuresFromStorage() {
  try {
    const { data, error } = await supabase.storage
      .from(FORECLOSURE_STORAGE_BUCKET)
      .download(FORECLOSURE_STORAGE_FILE);
    if (error || !data) return [];
    const rawText = await data.text();
    const parsed = JSON.parse(rawText);
    if (Array.isArray(parsed)) return parsed;
    if (Array.isArray(parsed?.records)) return parsed.records;
    return [];
  } catch (err) {
    console.warn('Storage foreclosure read skipped:', err.message);
    return [];
  }
}

async function writeForeclosuresToStorage(records) {
  try {
    const payload = JSON.stringify(records, null, 2);
    const { error } = await supabase.storage
      .from(FORECLOSURE_STORAGE_BUCKET)
      .upload(FORECLOSURE_STORAGE_FILE, Buffer.from(payload, 'utf8'), {
        upsert: true,
        contentType: 'application/json'
      });
    if (error) {
      console.warn('Storage foreclosure write warning:', error.message);
      return false;
    }
    return true;
  } catch (err) {
    console.warn('Storage foreclosure write error:', err.message);
    return false;
  }
}

function toTableRowPayload(r) {
  const n = normalizeForeclosureRecord(r);
  return {
    loan_id: n.loan_id,
    member_id: n.member_id,
    member_no: n.member_no,
    member_name: n.member_name,
    center_id: n.center_id,
    center_name: n.center_name,
    amount_sanctioned: n.amount_sanctioned,
    scheme_name: n.scheme_name,
    is_saving_plan: n.is_saving_plan,
    total_weeks: n.total_weeks,
    paid_weeks_before: n.paid_weeks_before,
    foreclosed_weeks_count: n.foreclosed_weeks_count,
    foreclosed_week_numbers: n.foreclosed_week_numbers,
    remaining_emi_gross: n.remaining_emi_gross,
    excluded_saving_amount: n.excluded_saving_amount,
    late_penalty_amount: n.late_penalty_amount,
    gross_settlement_amount: n.gross_settlement_amount,
    waiver_percentage: n.waiver_percentage,
    waiver_amount: n.waiver_amount,
    net_settlement_paid: n.net_settlement_paid,
    existing_saving_balance: n.existing_saving_balance,
    payment_mode: n.payment_mode,
    remarks: n.remarks,
    foreclosed_by_staff_id: n.foreclosed_by_staff_id,
    foreclosed_by_name: n.foreclosed_by_name,
    foreclosed_at: n.foreclosed_at || new Date().toISOString(),
    manager_status: n.manager_status,
    verified_by: n.verified_by,
    verified_by_name: n.verified_by_name,
    verified_at: n.verified_at,
    manager_remarks: n.manager_remarks,
    created_at: n.created_at || n.foreclosed_at || new Date().toISOString()
  };
}

async function fetchForeclosuresFromCollectionApi() {
  try {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 5000);
    const res = await fetch(`${COLLECTION_API_URL}/api/foreclosures`, { signal: controller.signal });
    clearTimeout(timer);
    if (!res.ok) return [];
    const data = await res.json();
    if (Array.isArray(data)) return data;
    if (Array.isArray(data?.records)) return data.records;
    return [];
  } catch (err) {
    console.warn('Collection Control foreclosures API fallback failed:', err.message);
    return [];
  }
}

async function reconstructForeclosuresFromSchedules() {
  try {
    const { data: schRows, error } = await supabase
      .from('collection_schedules')
      .select('id, loan_id, member_id, member_name, center_id, center_name, week_number, amount, emi_amount, saving_amount, collected_amount, plan_name, status, approved_at, approved_by')
      .ilike('plan_name', 'FORECLOSED%');
    if (error || !schRows || schRows.length === 0) return [];

    const loanIds = [...new Set(schRows.map(s => s.loan_id).filter(Boolean))];
    const [loansRes, allLoanSchRes] = await Promise.all([
      loanIds.length > 0
        ? supabase.from('loans').select('id, member_id, member_name, center_id, center_name, amount_sanctioned, scheme_name, is_saving_plan, total_saving').in('id', loanIds)
        : Promise.resolve({ data: [] }),
      loanIds.length > 0
        ? supabase.from('collection_schedules').select('id, loan_id, week_number, status, plan_name').in('loan_id', loanIds)
        : Promise.resolve({ data: [] })
    ]);

    const loanMap = {};
    (loansRes.data || []).forEach(l => { loanMap[String(l.id)] = l; });
    const allByLoan = {};
    (allLoanSchRes.data || []).forEach(s => {
      const k = String(s.loan_id);
      if (!allByLoan[k]) allByLoan[k] = [];
      allByLoan[k].push(s);
    });

    const grouped = {};
    schRows.forEach(s => {
      const key = String(s.loan_id || `${s.member_id}_${s.center_id}`);
      if (!grouped[key]) grouped[key] = [];
      grouped[key].push(s);
    });

    return Object.entries(grouped).map(([key, rows]) => {
      rows.sort((a, b) => (a.week_number || 0) - (b.week_number || 0));
      const first = rows[0];
      const loan = first.loan_id ? loanMap[String(first.loan_id)] : null;
      const allRows = first.loan_id ? (allByLoan[String(first.loan_id)] || rows) : rows;
      const netPaid = rows.reduce((sum, r) => sum + (Number(r.collected_amount) || 0), 0);
      const waiverPct = parseWaiverPctFromPlanName(first.plan_name);
      const isSaving = Boolean(loan?.is_saving_plan) || String(loan?.scheme_name || '').toLowerCase().includes('saving');
      const allReceived = rows.every(r => r.status === 'Received');
      const paidBefore = allRows.filter(r => r.status === 'Received' && !String(r.plan_name || '').toUpperCase().startsWith('FORECLOSED')).length;

      return normalizeForeclosureRecord({
        loan_id: first.loan_id || Number(key),
        member_id: loan?.member_id || first.member_id,
        member_name: loan?.member_name || first.member_name,
        center_id: loan?.center_id || first.center_id,
        center_name: loan?.center_name || first.center_name,
        amount_sanctioned: Number(loan?.amount_sanctioned) || 0,
        scheme_name: loan?.scheme_name || first.plan_name,
        is_saving_plan: isSaving,
        total_weeks: allRows.length,
        paid_weeks_before: paidBefore,
        foreclosed_weeks_count: rows.length,
        foreclosed_week_numbers: rows.map(r => r.week_number).filter(n => n != null),
        remaining_emi_gross: waiverPct > 0 && waiverPct < 100 ? Math.round(netPaid / (1 - waiverPct / 100)) : netPaid,
        excluded_saving_amount: 0,
        late_penalty_amount: 0,
        waiver_percentage: waiverPct,
        waiver_amount: waiverPct > 0 && waiverPct < 100 ? Math.max(0, Math.round(netPaid / (1 - waiverPct / 100)) - netPaid) : 0,
        net_settlement_paid: netPaid,
        existing_saving_balance: Number(loan?.total_saving) || 0,
        foreclosed_at: first.approved_at || null,
        manager_status: allReceived ? 'VERIFIED' : 'PENDING_VERIFICATION',
        verified_by: allReceived ? (first.approved_by || 'Manager') : null
      });
    });
  } catch (err) {
    console.warn('Reconstruct foreclosures fallback error:', err.message);
    return [];
  }
}

async function fetchForeclosuresData({ syncIfTableExists = true } = {}) {
  let tableExists = true;
  let source = 'supabase_table';
  let rawRecords = [];

  const { data: tableRows, error: tableErr } = await supabase
    .from('loan_foreclosures')
    .select('*')
    .order('foreclosed_at', { ascending: false });

  if (tableErr) {
    if (isMissingTableOrColError(tableErr)) {
      tableExists = false;
    } else {
      console.warn('loan_foreclosures query warning:', tableErr.message);
    }
  } else if (Array.isArray(tableRows) && tableRows.length > 0) {
    rawRecords = tableRows;
  }

  // Fallback chain if table missing OR empty
  if (!tableExists || rawRecords.length === 0) {
    const apiRecords = await fetchForeclosuresFromCollectionApi();
    if (apiRecords.length > 0) {
      rawRecords = apiRecords;
      source = 'collection_api';
    } else {
      const storageRecords = await readForeclosuresFromStorage();
      if (storageRecords.length > 0) {
        rawRecords = storageRecords;
        source = 'supabase_storage';
      } else {
        const reconstructed = await reconstructForeclosuresFromSchedules();
        if (reconstructed.length > 0) {
          rawRecords = reconstructed;
          source = 'collection_schedules';
        }
      }
    }

    // Auto-sync into public.loan_foreclosures once SQL table exists and was empty
    if (syncIfTableExists && tableExists && rawRecords.length > 0 && source !== 'supabase_table') {
      try {
        const upsertRows = rawRecords
          .map(toTableRowPayload)
          .filter(r => r.loan_id);
        if (upsertRows.length > 0) {
          const { error: syncErr } = await supabase
            .from('loan_foreclosures')
            .upsert(upsertRows, { onConflict: 'loan_id' });
          if (syncErr) {
            console.warn('Auto-sync into loan_foreclosures skipped:', syncErr.message);
          } else {
            source = 'supabase_table_synced';
          }
        }
      } catch (syncEx) {
        console.warn('Auto-sync exception:', syncEx.message);
      }
    }
  }

  const normalized = rawRecords.map(normalizeForeclosureRecord);
  if (normalized.length === 0) {
    return {
      records: [],
      summary: buildForeclosuresSummary([]),
      sqlReady: tableExists,
      source
    };
  }

  // Enrich with center branch, staff names, member_no, and live schedule verification state
  const loanIds = [...new Set(normalized.map(r => r.loan_id).filter(Boolean))];
  const memberIds = [...new Set(normalized.map(r => r.member_id).filter(Boolean))];
  const centerIds = [...new Set(normalized.map(r => r.center_id).filter(Boolean))];

  const [centersRes, staffRes, membersRes, schRes] = await Promise.all([
    centerIds.length > 0 ? supabase.from('centers').select('id, name, staff_id').in('id', centerIds) : Promise.resolve({ data: [] }),
    supabase.from('staff').select('staff_id, name, branch'),
    memberIds.length > 0 ? supabase.from('members').select('id, member_no').in('id', memberIds) : Promise.resolve({ data: [] }),
    loanIds.length > 0
      ? supabase.from('collection_schedules').select('id, loan_id, status, plan_name').in('loan_id', loanIds).ilike('plan_name', 'FORECLOSED%')
      : Promise.resolve({ data: [] })
  ]);

  const centerMap = {};
  (centersRes.data || []).forEach(c => { centerMap[String(c.id)] = c; });

  const staffMap = {};
  (staffRes.data || []).forEach(st => {
    if (st.staff_id) staffMap[String(st.staff_id).trim().toUpperCase()] = st;
  });

  const memberNoMap = {};
  (membersRes.data || []).forEach(m => {
    if (m.id && m.member_no) memberNoMap[String(m.id)] = m.member_no;
  });

  const schByLoan = {};
  (schRes.data || []).forEach(s => {
    const k = String(s.loan_id);
    if (!schByLoan[k]) schByLoan[k] = [];
    schByLoan[k].push(s);
  });

  const enriched = normalized.map(r => {
    const center = r.center_id ? centerMap[String(r.center_id)] : null;
    const staffIdKey = String(r.foreclosed_by_staff_id || center?.staff_id || '').trim().toUpperCase();
    const staffInfo = staffIdKey ? staffMap[staffIdKey] : null;
    const loanSchs = r.loan_id ? (schByLoan[String(r.loan_id)] || []) : [];
    const paidSchCount = loanSchs.filter(s => s.status === 'Paid' || s.status === 'Partial').length;
    const receivedSchCount = loanSchs.filter(s => s.status === 'Received').length;
    const effectiveStatus = (loanSchs.length > 0 && paidSchCount === 0 && receivedSchCount > 0)
      ? 'VERIFIED'
      : r.manager_status;

    return {
      ...r,
      center_name: r.center_name || center?.name || 'Unknown Center',
      branch: staffInfo?.branch || 'N/A',
      foreclosed_by_staff_id: r.foreclosed_by_staff_id || center?.staff_id || null,
      foreclosed_by_name: r.foreclosed_by_name || staffInfo?.name || null,
      member_no: (r.member_id && memberNoMap[String(r.member_id)]) || r.member_no,
      manager_status: effectiveStatus,
      schedule_ids: loanSchs.map(s => s.id),
      pending_schedules_count: paidSchCount,
      received_schedules_count: receivedSchCount
    };
  });

  enriched.sort((a, b) => String(b.foreclosed_at || '').localeCompare(String(a.foreclosed_at || '')));

  return {
    records: enriched,
    summary: buildForeclosuresSummary(enriched),
    sqlReady: tableExists,
    source
  };
}

async function syncForeclosureVerifyState(loanIds, { verifiedBy, verifiedByName, managerRemarks }) {
  const uniqueLoanIds = [...new Set((loanIds || []).map(Number).filter(n => Number.isFinite(n) && n > 0))];
  if (uniqueLoanIds.length === 0) return;

  const nowIso = new Date().toISOString();
  let resolvedVerifierName = verifiedByName || null;
  if (!resolvedVerifierName && verifiedBy) {
    try {
      const { data: st } = await supabase
        .from('staff')
        .select('name')
        .ilike('staff_id', String(verifiedBy).trim())
        .maybeSingle();
      if (st?.name) resolvedVerifierName = st.name;
    } catch (_) {}
  }

  // 1. Update public.loan_foreclosures if table exists
  try {
    const { error } = await supabase
      .from('loan_foreclosures')
      .update({
        manager_status: 'VERIFIED',
        verified_by: verifiedBy || 'Manager',
        verified_by_name: resolvedVerifierName || verifiedBy || 'Manager',
        verified_at: nowIso,
        ...(managerRemarks !== undefined ? { manager_remarks: managerRemarks } : {})
      })
      .in('loan_id', uniqueLoanIds);
    if (error && !isMissingTableOrColError(error)) {
      console.warn('loan_foreclosures verify update warning:', error.message);
    }
  } catch (err) {
    console.warn('loan_foreclosures verify update skipped:', err.message);
  }

  // 2. Update Storage records.json
  try {
    const storageRecords = await readForeclosuresFromStorage();
    if (storageRecords.length > 0) {
      let modified = false;
      const loanIdSet = new Set(uniqueLoanIds.map(String));
      const updatedStorage = storageRecords.map(rec => {
        if (!loanIdSet.has(String(rec.loan_id))) return rec;
        modified = true;
        return {
          ...rec,
          manager_status: 'VERIFIED',
          verified_by: verifiedBy || 'Manager',
          verified_by_name: resolvedVerifierName || verifiedBy || 'Manager',
          verified_at: nowIso,
          manager_remarks: managerRemarks !== undefined ? managerRemarks : (rec.manager_remarks || null)
        };
      });
      if (modified) {
        await writeForeclosuresToStorage(updatedStorage);
      }
    }
  } catch (err) {
    console.warn('Storage verify sync skipped:', err.message);
  }
}

// Foreclosures API: Fetch all force closures with Supabase table + Collection API + Storage fallback
app.get('/api/foreclosures', cacheMiddleware(10), async (req, res) => {
  try {
    const data = await coalesceRequest('foreclosures', () => fetchForeclosuresData({ syncIfTableExists: true }));
    res.json(data);
  } catch (error) {
    console.error('Foreclosures fetch error:', error);
    res.status(500).json({ error: error.message });
  }
});

// Verify & Approve a Force Closure: updates loan_foreclosures, storage records.json, Collection API, and foreclosed schedules (Paid -> Received, NO savings credit)
app.post('/api/foreclosures/:loanId/verify', async (req, res) => {
  const loanId = Number(req.params.loanId);
  if (!Number.isFinite(loanId) || loanId <= 0) {
    return res.status(400).json({ error: 'Valid loanId is required.' });
  }

  const { verifiedBy, verifiedByName, managerRemarks } = req.body || {};
  const nowIso = new Date().toISOString();

  try {
    let resolvedVerifierName = verifiedByName || null;
    if (!resolvedVerifierName && verifiedBy) {
      const { data: st } = await supabase
        .from('staff')
        .select('name')
        .ilike('staff_id', String(verifiedBy).trim())
        .maybeSingle();
      if (st?.name) resolvedVerifierName = st.name;
    }

    // 1. Best-effort forward to Collection Control API if online & available
    try {
      const controller = new AbortController();
      const timer = setTimeout(() => controller.abort(), 5000);
      await fetch(`${COLLECTION_API_URL}/api/foreclosures/${loanId}/verify`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
          verifiedBy: verifiedBy || 'Manager',
          verifiedByName: resolvedVerifierName || verifiedBy || 'Manager',
          managerRemarks: managerRemarks || null
        }),
        signal: controller.signal
      });
      clearTimeout(timer);
    } catch (apiErr) {
      console.warn('Collection API verify forward skipped:', apiErr.message);
    }

    // 2. Load current foreclosure record so we have foreclosed_week_numbers & full metadata
    const { records } = await fetchForeclosuresData({ syncIfTableExists: true });
    const existingRecord = records.find(r => Number(r.loan_id) === loanId) || null;
    const fcByLoanMap = existingRecord ? { [String(loanId)]: existingRecord } : null;

    // 3. Ensure public.loan_foreclosures table (if exists) is updated or upserted as VERIFIED
    try {
      const { data: existingRow, error: selErr } = await supabase
        .from('loan_foreclosures')
        .select('id')
        .eq('loan_id', loanId)
        .maybeSingle();

      if (!selErr) {
        if (existingRow) {
          await supabase
            .from('loan_foreclosures')
            .update({
              manager_status: 'VERIFIED',
              verified_by: verifiedBy || 'Manager',
              verified_by_name: resolvedVerifierName || verifiedBy || 'Manager',
              verified_at: nowIso,
              manager_remarks: managerRemarks || null
            })
            .eq('loan_id', loanId);
        } else if (existingRecord) {
          await supabase
            .from('loan_foreclosures')
            .upsert([toTableRowPayload({
              ...existingRecord,
              manager_status: 'VERIFIED',
              verified_by: verifiedBy || 'Manager',
              verified_by_name: resolvedVerifierName || verifiedBy || 'Manager',
              verified_at: nowIso,
              manager_remarks: managerRemarks || null
            })], { onConflict: 'loan_id' });
        }
      }
    } catch (tblErr) {
      console.warn('loan_foreclosures verify DB step skipped:', tblErr.message);
    }

    // 4. Sync Supabase Storage records.json
    await syncForeclosureVerifyState([loanId], {
      verifiedBy: verifiedBy || 'Manager',
      verifiedByName: resolvedVerifierName || verifiedBy || 'Manager',
      managerRemarks: managerRemarks || null
    });

    // 5. Mark matching foreclosed collection_schedules rows Paid/Partial -> Received WITHOUT crediting WEEKLY_SAVING
    let updatedSchedulesCount = 0;
    const { data: loanSchedules, error: schFetchErr } = await supabase
      .from('collection_schedules')
      .select('id, loan_id, week_number, status, plan_name, approved_at')
      .eq('loan_id', loanId)
      .in('status', ['Paid', 'Partial']);

    if (schFetchErr) throw schFetchErr;

    const matchingForeclosedRows = (loanSchedules || []).filter(s => isForeclosedSchedule(s, fcByLoanMap));
    const withTsIds = matchingForeclosedRows.filter(s => s.approved_at).map(s => s.id);
    const withoutTsIds = matchingForeclosedRows.filter(s => !s.approved_at).map(s => s.id);

    if (withTsIds.length > 0) {
      const { error: updErr1 } = await supabase
        .from('collection_schedules')
        .update({ status: 'Received', approved_by: verifiedBy || 'Manager' })
        .in('id', withTsIds);
      if (updErr1) throw updErr1;
      updatedSchedulesCount += withTsIds.length;
    }

    if (withoutTsIds.length > 0) {
      const { error: updErr2 } = await supabase
        .from('collection_schedules')
        .update({ status: 'Received', approved_by: verifiedBy || 'Manager', approved_at: nowIso })
        .in('id', withoutTsIds);
      if (updErr2) throw updErr2;
      updatedSchedulesCount += withoutTsIds.length;
    }

    flushCache();
    const refreshed = await fetchForeclosuresData({ syncIfTableExists: false });
    const updatedRecord = refreshed.records.find(r => Number(r.loan_id) === loanId) || existingRecord;

    res.json({
      message: 'Force closure verified & approved successfully',
      updatedSchedulesCount,
      record: updatedRecord
    });
  } catch (error) {
    console.error('Foreclosure verify error:', error);
    res.status(500).json({ error: error.message });
  }
});

// Fetch stats for the dashboard and sidebar indicators
app.get('/api/stats', cacheMiddleware(10), async (req, res) => {
  try {
    const data = await coalesceRequest('stats', async () => {
      const startOfMonth = new Date();
      startOfMonth.setDate(1);
      startOfMonth.setHours(0, 0, 0, 0);
      const today = new Date().toISOString().split('T')[0];

      const [loansRes, schedulesRes, foreclosuresData] = await Promise.all([
        supabase.from('loans').select('status, amount_sanctioned, credited_at'),
        (async () => {
          let r = await supabase.from('collection_schedules').select('center_id, loan_id, week_number, amount, collected_amount, saving_amount, plan_name, status, scheduled_date');
          if (r.error && isMissingTableOrColError(r.error)) {
            r = await supabase.from('collection_schedules').select('center_id, amount, collected_amount, status, scheduled_date');
          }
          return r;
        })(),
        fetchForeclosuresData({ syncIfTableExists: false }).catch(() => ({ records: [], summary: { totalCount: 0, pendingCount: 0 } }))
      ]);

      if (loansRes.error) throw loansRes.error;
      if (schedulesRes.error) throw schedulesRes.error;

      const allLoans = loansRes.data || [];
      const allSchedules = schedulesRes.data || [];
      const foreclosureRecords = foreclosuresData.records || [];
      const foreclosureByLoanId = {};
      foreclosureRecords.forEach(fc => {
        if (fc.loan_id) foreclosureByLoanId[String(fc.loan_id)] = fc;
      });

      // Filter and compute in memory
      const creditedLoans = allLoans.filter(l => 
        ['CREDITED', 'DISBURSED', 'COMPLETED', 'ARCHIVED', 'CLOSED'].includes(l.status) && 
        l.credited_at >= startOfMonth.toISOString()
      );
      const totalCredited = creditedLoans.reduce((sum, l) => sum + (Number(l.amount_sanctioned) || 0), 0);

      const nonForeclosedSchedules = allSchedules.filter(s => !isForeclosedSchedule(s, foreclosureByLoanId));
      const pendingCollectionCount = nonForeclosedSchedules.filter(s => s.status !== 'Received' && s.status !== 'Paid' && s.scheduled_date === today).length;
      const missingAmount = nonForeclosedSchedules.filter(s => s.status !== 'Received' && s.scheduled_date <= today)
        .reduce((sum, s) => {
          const penalty = getPenalty(s.scheduled_date, s.status);
          const due = Math.max(0, (Number(s.amount) || 0) + penalty - (Number(s.collected_amount) || 0));
          return sum + due;
        }, 0);
      const unpaidAmount = nonForeclosedSchedules.filter(s => s.status !== 'Received' && s.status !== 'Paid' && s.scheduled_date <= today)
        .reduce((sum, s) => {
          const due = Math.max(0, (Number(s.amount) || 0) - (Number(s.collected_amount) || 0));
          return sum + due;
        }, 0);

      const paidSchedules = allSchedules.filter(s => s.status === 'Paid');
      const paidRegularCount = paidSchedules.filter(s => !isForeclosedSchedule(s, foreclosureByLoanId)).length;
      const paidForeclosedLoanIds = new Set(
        paidSchedules
          .filter(s => isForeclosedSchedule(s, foreclosureByLoanId))
          .map(s => String(s.loan_id || s.center_id))
      );
      const pendingReceiptCount = paidRegularCount + paidForeclosedLoanIds.size;
      const pendingReceiptAmount = paidSchedules
        .reduce((sum, s) => sum + (Number(s.collected_amount) || Number(s.amount) || 0), 0);

      const pendingForeclosureCount = foreclosuresData.summary?.pendingCount ?? foreclosureRecords.filter(r => r.manager_status !== 'VERIFIED').length;
      const totalForeclosuresCount = foreclosuresData.summary?.totalCount ?? foreclosureRecords.length;
      const pendingForeclosureAmount = foreclosureRecords
        .filter(r => r.manager_status !== 'VERIFIED')
        .reduce((sum, r) => sum + (Number(r.net_settlement_paid) || 0), 0);

      return {
        totalDisbursed: totalCredited,
        pendingCollectionCount: pendingCollectionCount || 0,
        missingAmount: missingAmount,
        unpaidAmount: unpaidAmount,
        pendingReceiptCount: pendingReceiptCount || 0,
        pendingReceiptAmount: pendingReceiptAmount || 0,
        pendingForeclosureCount,
        pendingForeclosureAmount,
        totalForeclosuresCount
      };
    });


    res.json(data);
  } catch (error) {
    console.error('Stats error:', error);
    res.status(500).json({ error: error.message });
  }
});

// Endpoint to fetch specific profile (used when name is missing in localStorage)
app.get('/api/profile/:staffId', async (req, res) => {
  try {
    const { data: user, error } = await supabase
      .from('staff')
      .select('name, staff_id, role, branch')
      .ilike('staff_id', req.params.staffId)
      .single();

    if (error) throw error;
    res.json(user);
  } catch (error) {
    res.status(404).json({ message: 'Profile not found' });
  }
});

// Fetch centers with active loan activity
app.get('/api/centers', cacheMiddleware(10), async (req, res) => {
  try {
    const data = await coalesceRequest('centers', async () => {
      // Fetch all required data concurrently for maximum performance
      const [pdData, regularLoans, readyLoansRaw, staffData, allMembers, allCenters] = await Promise.all([
        fetchAll(() => 
          supabase
            .from('pd_verifications')
            .select('member_id')
            .or('status.ilike.APPROVED,status.ilike.VERIFIED,pd_verified.eq.true')
        ),
        fetchAll(() => 
          supabase
            .from('loans')
            .select('center_id, status, amount_sanctioned, member_id, disbursement_app_status')
            .in('status', ['APPROVED', 'SANCTIONED', 'CREDITED', 'DISBURSED'])
        ),
        fetchAll(() => 
          supabase
            .from('loans')
            .select('center_id, status, amount_sanctioned, member_id, disbursement_app_status')
            .in('status', ['READY FOR PD', 'VERIFIED'])
        ),
        supabase
          .from('staff')
          .select('staff_id, branch'),
        fetchAll(() => 
          supabase
            .from('members')
            .select('id, center_id')
        ),
        supabase
          .from('centers')
          .select('*')
      ]);

      if (staffData.error) throw staffData.error;
      if (allCenters.error) throw allCenters.error;

      const approvedMemberIds = (pdData || []).map(pd => String(pd.member_id)).filter(Boolean);
      const approvedMemberSet = new Set(approvedMemberIds);

      // We no longer strictly filter activeLoans to only PD-approved ones.
      // We want to fetch all centers that have any active loan (even pending PD).
      const activeLoans = [...(regularLoans || []), ...(readyLoansRaw || [])];

      if (!activeLoans || activeLoans.length === 0) {
        return [];
      }

      const readyCenterIds = new Set(activeLoans.map(l => String(l.center_id)).filter(Boolean));

      // Filter centers in memory and sort by name
      const centers = (allCenters.data || [])
        .filter(c => readyCenterIds.has(String(c.id)));
      centers.sort((a, b) => (a.name || '').localeCompare(b.name || ''));

      const branchMap = {};
      if (staffData.data) {
        staffData.data.forEach(s => {
          if (s.staff_id) branchMap[s.staff_id] = s.branch;
        });
      }

      // 3. Attach stage info, branch, and stats to centers
      const enrichedCenters = centers.map(c => {
        const centerLoans = activeLoans.filter(l => String(l.center_id) === String(c.id));
        const centerMembers = (allMembers || []).filter(m => String(m.center_id) === String(c.id));
        
        // Group completion check: Are all members who applied for loans in this center PD approved?
        const allCenterLoans = [...(regularLoans || []), ...(readyLoansRaw || [])]
          .filter(l => String(l.center_id) === String(c.id));
        const loansMembers = [...new Set(allCenterLoans.map(l => String(l.member_id)))];
        const approvedLoansMembers = loansMembers.filter(mId => approvedMemberSet.has(mId));
        const isPDComplete = loansMembers.length > 0 && approvedLoansMembers.length === loansMembers.length;

        // Stage logic — VERIFIED status treated same as READY FOR PD
        const isReadyForPd = centerLoans.some(l => l.status === 'READY FOR PD' || l.status === 'VERIFIED');
        const isApproved = centerLoans.some(l => l.status === 'APPROVED');
        const isSanctioned = centerLoans.some(l => l.status === 'SANCTIONED');
        
        // Strict Check: ALL members must be CREDITED or DISBURSED, and at least one must be CREDITED (not yet scheduled)
        const hasCredited = centerLoans.some(l => l.status === 'CREDITED');
        const allProcessed = centerLoans.length > 0 && centerLoans.every(l => 
          ['CREDITED', 'DISBURSED'].includes(l.status)
        );
        const isCredited = allProcessed && hasCredited;

        const stage = isReadyForPd ? 'PD' : isApproved ? 'APPROVAL' : isSanctioned ? 'DISBURSEMENT' : isCredited ? 'READY_TO_SCHEDULE' : 'PENDING';

        // Statistics: Only sum loans that are part of the current stage
        // If we are ready to schedule, only sum the CREDITED loans
        const relevantLoans = isCredited 
          ? centerLoans.filter(l => l.status === 'CREDITED')
          : centerLoans;
        const totalAmount = relevantLoans.reduce((sum, l) => sum + (Number(l.amount_sanctioned || 0)), 0);

        return {
          ...c,
          branch: branchMap[c.staff_id] || 'N/A',
          amount: totalAmount,
          canSanction: isPDComplete && (isApproved || isReadyForPd),
          canSchedule: isCredited,
          isWaitingCredit: isSanctioned && !isCredited,
          membersCount: centerLoans.length,
          totalMembersInGroup: centerMembers.length,
          approvedMembersCount: approvedLoansMembers.length,
          isPDComplete,
          stage: stage
        };
      });

      return enrichedCenters;
    });

    res.json(data);
  } catch (error) {
    console.error('Centers fetch error:', error);
    res.status(500).json({ error: error.message });
  }
});


// Fetch all collection schedules (Consolidated & Enriched)
app.get('/api/schedules', cacheMiddleware(10), async (req, res) => {
  try {
    const { data: schedules, error: schError } = await supabase
      .from('collection_schedules')
      .select('*')
      .order('scheduled_date', { ascending: false });

    if (schError) throw schError;

    // Fetch all needed mapping data in parallel
    const [centersRes, staffRes, loansRes] = await Promise.all([
      supabase.from('centers').select('id, staff_id'),
      supabase.from('staff').select('staff_id, branch, name'),
      supabase.from('loans').select('id, member_id, mobile_no, nominee_name, nominee_mobile, nominee_relationship')
    ]);

    if (centersRes.error) console.error('Centers mapping error:', centersRes.error);
    if (staffRes.error) console.error('Staff mapping error:', staffRes.error);
    if (loansRes.error) console.error('Loans mapping error:', loansRes.error);

    const centers = centersRes.data || [];
    const staffList = staffRes.data || [];
    const loansList = loansRes.data || [];

    // Create lookup maps with extreme normalization
    const centerToStaffMap = {};
    centers.forEach(c => {
      if (c.id) {
        const cidKey = String(c.id).trim().toLowerCase();
        centerToStaffMap[cidKey] = c.staff_id;
      }
    });

    const staffInfoMap = {};
    staffList.forEach(st => {
      if (st.staff_id) {
        const sidKey = String(st.staff_id).trim().toLowerCase();
        staffInfoMap[sidKey] = {
          branch: st.branch,
          name: st.name
        };
      }
    });

    const loanMap = {};
    const memberLoanMap = {};
    loansList.forEach(l => {
      if (l.id) {
        loanMap[String(l.id)] = l;
      }
      if (l.member_id) {
        memberLoanMap[String(l.member_id)] = l;
      }
    });

    // Enrich schedules with staff details and loan/member/nominee details
    const enriched = (schedules || []).map(s => {
      const cidKey = s.center_id ? String(s.center_id).trim().toLowerCase() : null;
      const staffId = cidKey ? centerToStaffMap[cidKey] : null;
      const sidKey = staffId ? String(staffId).trim().toLowerCase() : null;
      const info = sidKey ? staffInfoMap[sidKey] : null;
      const loan = (s.loan_id ? loanMap[String(s.loan_id)] : null) || (s.member_id ? memberLoanMap[String(s.member_id)] : null);
      
      return {
        ...s,
        is_foreclosed: isForeclosedSchedule(s),
        staff_id: staffId ? String(staffId).trim() : 'N/A',
        staff_name: info?.name || 'Unknown',
        branch: info?.branch || 'N/A',
        mobile_no: loan?.mobile_no || null,
        nominee_name: loan?.nominee_name || null,
        nominee_mobile: loan?.nominee_mobile || null,
        nominee_relationship: loan?.nominee_relationship || null,
        penalty: isForeclosedSchedule(s) ? 0 : getPenalty(s.scheduled_date, s.status)
      };
    });

    res.json(enriched);
  } catch (error) {
    console.error('Schedule enrichment critical error:', error);
    res.status(500).json({ error: error.message });
  }
});

// Helper: Credit weekly saving into member_savings ledger & loans.total_saving when collection is Received
async function creditWeeklySavingsForSchedules(schedulesList, actorId) {
  if (!Array.isArray(schedulesList) || schedulesList.length === 0) return;

  try {
    // NEVER credit weekly savings for foreclosed rows (saving_amount = 0 / plan_name = FORECLOSED...)
    const eligibleSchedules = schedulesList.filter(s => {
      if (!s) return false;
      if (isForeclosedSchedule(s)) return false;
      if (s.saving_amount !== null && s.saving_amount !== undefined && Number(s.saving_amount) === 0) return false;
      return true;
    });
    if (eligibleSchedules.length === 0) return;

    const memberOrLoanIds = [...new Set(
      eligibleSchedules.flatMap(s => [s.loan_id, s.member_id]).filter(Boolean)
    )];
    if (memberOrLoanIds.length === 0) return;

    // Fetch matching loans to check saving_per_week & scheme_name
    const { data: loans } = await supabase
      .from('loans')
      .select('id, member_id, member_name, scheme_name, status, is_saving_plan, saving_per_week, total_saving')
      .or(`id.in.(${memberOrLoanIds.join(',')}),member_id.in.(${memberOrLoanIds.join(',')})`);

    const loanById = {};
    const loanByMemberId = {};
    (loans || []).forEach(l => {
      if (l.id) loanById[String(l.id)] = l;
      if (l.member_id) loanByMemberId[String(l.member_id)] = l;
    });

    const savingRows = [];
    const loanIncrementMap = {};

    for (const s of eligibleSchedules) {
      const loan = (s.loan_id && loanById[String(s.loan_id)]) || loanById[String(s.member_id)] || loanByMemberId[String(s.member_id)];
      const isSavingLoan = Boolean(loan?.is_saving_plan) || String(loan?.scheme_name || s.plan_name || '').toLowerCase().includes('saving');
      const hasExplicitSaving = s.saving_amount !== null && s.saving_amount !== undefined;
      const savingAmt = hasExplicitSaving
        ? (Number(s.saving_amount) || 0)
        : (isSavingLoan ? (Number(loan?.saving_per_week) || 100) : 0);

      if (savingAmt > 0 && loan?.id) {
        savingRows.push({
          loan_id: loan.id,
          member_id: loan.member_id || null,
          member_name: s.member_name || loan.member_name || 'Unknown',
          center_id: s.center_id || null,
          center_name: s.center_name || null,
          schedule_id: s.id,
          week_number: s.week_number || null,
          transaction_type: 'WEEKLY_SAVING',
          amount: savingAmt,
          notes: `Week ${s.week_number || '?'} Saving Collection`,
          created_by: actorId || 'Manager'
        });
        loanIncrementMap[loan.id] = (loanIncrementMap[loan.id] || 0) + savingAmt;
      }
    }

    if (savingRows.length === 0) return;

    // Check which schedule_ids already exist in member_savings so we never double-credit
    const scheduleIds = savingRows.map(r => r.schedule_id).filter(Boolean);
    const { data: existingRows, error: checkErr } = await supabase
      .from('member_savings')
      .select('schedule_id')
      .in('schedule_id', scheduleIds);

    if (checkErr) {
      console.warn('member_savings check skipped (run add_saving_plan_setup.sql if table missing):', checkErr.message);
      return;
    }

    const existingScheduleIds = new Set((existingRows || []).map(r => String(r.schedule_id)));
    const newSavingRows = savingRows.filter(r => !existingScheduleIds.has(String(r.schedule_id)));

    if (newSavingRows.length > 0) {
      const { error: insErr } = await supabase
        .from('member_savings')
        .insert(newSavingRows);

      if (insErr) {
        console.warn('member_savings insert skipped:', insErr.message);
        return;
      }
    }

    // Recompute total_saving per loan from member_savings to keep it exact
    const updatedLoanIds = Object.keys(loanIncrementMap);
    for (const lid of updatedLoanIds) {
      const { data: ledger } = await supabase
        .from('member_savings')
        .select('transaction_type, amount')
        .eq('loan_id', Number(lid));

      if (ledger) {
        const netSaving = ledger.reduce((sum, r) => {
          if (r.transaction_type === 'WEEKLY_SAVING') return sum + (Number(r.amount) || 0);
          if (r.transaction_type === 'WITHDRAWAL') return sum - (Number(r.amount) || 0);
          return sum;
        }, 0);
        await supabase
          .from('loans')
          .update({ total_saving: Math.max(0, netSaving) })
          .eq('id', Number(lid));
      }
    }
  } catch (err) {
    console.warn('Saving credit helper warning:', err.message);
  }
}

// Helper: mark matching Paid/Partial schedules Received while preserving existing RO collection timestamps (approved_at)
async function markSchedulesReceivedPreserveTimestamp(matchingRows, managerId = 'Manager') {
  if (!Array.isArray(matchingRows) || matchingRows.length === 0) return [];

  const withTimestampIds = matchingRows.filter(r => r.approved_at).map(r => r.id);
  const withoutTimestampIds = matchingRows.filter(r => !r.approved_at).map(r => r.id);
  const updatedRows = [];

  if (withTimestampIds.length > 0) {
    const { data, error } = await supabase
      .from('collection_schedules')
      .update({ status: 'Received', approved_by: managerId })
      .in('id', withTimestampIds)
      .select();
    if (error) throw error;
    updatedRows.push(...(data || []));
  }

  if (withoutTimestampIds.length > 0) {
    const { data, error } = await supabase
      .from('collection_schedules')
      .update({ status: 'Received', approved_by: managerId, approved_at: new Date().toISOString() })
      .in('id', withoutTimestampIds)
      .select();
    if (error) throw error;
    updatedRows.push(...(data || []));
  }

  await creditWeeklySavingsForSchedules(updatedRows, managerId);

  // If any received schedules were foreclosed rows, synchronize their foreclosure verification state once all foreclosed rows for that loan are Received
  const foreclosedLoanIds = [...new Set(
    updatedRows
      .filter(r => isForeclosedSchedule(r))
      .map(r => r.loan_id)
      .filter(Boolean)
  )];
  if (foreclosedLoanIds.length > 0) {
    const { data: remainingPaid } = await supabase
      .from('collection_schedules')
      .select('loan_id, plan_name')
      .in('loan_id', foreclosedLoanIds)
      .in('status', ['Paid', 'Partial']);
    const stillPendingLoanIds = new Set(
      (remainingPaid || []).filter(r => isForeclosedSchedule(r)).map(r => String(r.loan_id))
    );
    const fullyVerifiedLoanIds = foreclosedLoanIds.filter(lid => !stillPendingLoanIds.has(String(lid)));
    if (fullyVerifiedLoanIds.length > 0) {
      await syncForeclosureVerifyState(fullyVerifiedLoanIds, { verifiedBy: managerId });
    }
  }

  flushCache();
  return updatedRows;
}

// Mark all schedules for a center on a specific date as received
app.put('/api/schedules/receive-bulk', async (req, res) => {
  const { centerId, scheduledDate, staffId } = req.body;
  try {
    const { data: matchingRows, error: matchErr } = await supabase
      .from('collection_schedules')
      .select('id, approved_at')
      .eq('center_id', centerId)
      .eq('scheduled_date', scheduledDate)
      .in('status', ['Paid', 'Partial']);

    if (matchErr) throw matchErr;
    const updatedRows = await markSchedulesReceivedPreserveTimestamp(matchingRows, staffId || 'Manager');
    res.json({ message: `Successfully received ${updatedRows.length} schedules`, count: updatedRows.length });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

// Fetch all schedules in 'Paid' status waiting for manager's receipt, grouped by staff and date
app.get('/api/schedules/pending-receive', cacheMiddleware(5), async (req, res) => {
  try {
    let schRes = await supabase
      .from('collection_schedules')
      .select('id, center_id, center_name, loan_id, member_id, member_name, week_number, amount, emi_amount, saving_amount, collected_amount, plan_name, status, scheduled_date, approved_at')
      .eq('status', 'Paid');

    if (schRes.error && isMissingTableOrColError(schRes.error)) {
      schRes = await supabase
        .from('collection_schedules')
        .select('id, center_id, center_name, member_id, member_name, week_number, amount, collected_amount, status, scheduled_date, approved_at')
        .eq('status', 'Paid');
    }

    if (schRes.error) throw schRes.error;
    const schedules = schRes.data || [];

    if (schedules.length === 0) {
      return res.json([]);
    }

    // Fetch centers, staff, foreclosures, and members for enrichment
    const [centersRes, staffRes, foreclosuresData, membersRes] = await Promise.all([
      supabase.from('centers').select('id, staff_id'),
      supabase.from('staff').select('staff_id, name, branch'),
      fetchForeclosuresData({ syncIfTableExists: false }).catch(() => ({ records: [] })),
      supabase.from('members').select('id, member_no')
    ]);

    const centers = centersRes.data || [];
    const staffList = staffRes.data || [];
    const foreclosureByLoanId = {};
    (foreclosuresData.records || []).forEach(fc => {
      if (fc.loan_id) foreclosureByLoanId[String(fc.loan_id)] = fc;
    });
    const memberNoMap = {};
    (membersRes.data || []).forEach(m => {
      if (m.id && m.member_no) memberNoMap[String(m.id)] = m.member_no;
    });

    const centerToStaffMap = {};
    centers.forEach(c => {
      if (c.id) centerToStaffMap[c.id] = c.staff_id;
    });

    const staffInfoMap = {};
    staffList.forEach(st => {
      if (st.staff_id) {
        staffInfoMap[st.staff_id] = {
          name: st.name,
          branch: st.branch || 'N/A'
        };
      }
    });

    const groupings = {};
    const ensureGroup = (staffId, dateKey) => {
      const staffInfo = staffInfoMap[staffId] || { name: 'Unassigned Staff', branch: 'N/A' };
      const groupKey = `${staffId}_${dateKey}`;
      if (!groupings[groupKey]) {
        groupings[groupKey] = {
          key: groupKey,
          staff_id: staffId,
          staff_name: staffInfo.name,
          branch: staffInfo.branch,
          scheduled_date: dateKey,
          total_collected: 0,
          regular_emi_collected: 0,
          regular_saving_collected: 0,
          foreclosure_collected: 0,
          collections_count: 0,
          schedule_ids: [],
          centers: {}
        };
      }
      return groupings[groupKey];
    };

    const ensureCenter = (grp, cid, centerName) => {
      if (!grp.centers[cid]) {
        grp.centers[cid] = {
          center_id: cid,
          center_name: centerName || 'Unknown Center',
          collected: 0,
          members: []
        };
      }
      return grp.centers[cid];
    };

    // Separate foreclosed rows so each loan_id is grouped into ONE summary entry
    const foreclosedGroups = {};

    schedules.forEach(s => {
      const staffId = centerToStaffMap[s.center_id] || 'unassigned';
      if (isForeclosedSchedule(s, foreclosureByLoanId)) {
        const fc = s.loan_id ? foreclosureByLoanId[String(s.loan_id)] : null;
        const fcDateKey = (s.approved_at ? getIstDateStr(new Date(s.approved_at)) : null) || fc?.foreclosed_date_ist || s.scheduled_date;
        const loanKey = `${staffId}_${fcDateKey}_${s.loan_id || s.member_id || s.id}`;
        if (!foreclosedGroups[loanKey]) {
          foreclosedGroups[loanKey] = { staffId, dateKey: fcDateKey, fc, rows: [] };
        }
        foreclosedGroups[loanKey].rows.push(s);
        return;
      }

      const grp = ensureGroup(staffId, s.scheduled_date);
      const amt = Number(s.collected_amount) || Number(s.amount) || 0;
      const savingPart = (s.saving_amount !== null && s.saving_amount !== undefined)
        ? Math.min(amt, Number(s.saving_amount) || 0)
        : 0;
      const emiPart = Math.max(0, amt - savingPart);

      grp.total_collected += amt;
      grp.regular_emi_collected += emiPart;
      grp.regular_saving_collected += savingPart;
      grp.collections_count += 1;
      grp.schedule_ids.push(s.id);

      const centerObj = ensureCenter(grp, s.center_id, s.center_name);
      centerObj.collected += amt;
      centerObj.members.push({
        schedule_id: s.id,
        loan_id: s.loan_id || null,
        member_id: s.member_id || null,
        member_no: (s.member_id && memberNoMap[String(s.member_id)]) || (s.member_id ? `LN-${s.member_id}` : null),
        member_name: s.member_name,
        amount: Number(s.amount) || 0,
        emi_amount: emiPart,
        saving_amount: savingPart,
        collected_amount: amt,
        status: s.status,
        is_foreclosure: false
      });
    });

    // Add grouped foreclosed loans (1 row per loan_id)
    Object.values(foreclosedGroups).forEach(({ staffId, dateKey, fc, rows }) => {
      rows.sort((a, b) => (a.week_number || 0) - (b.week_number || 0));
      const first = rows[0];
      const grp = ensureGroup(staffId, dateKey);
      const rowCollectedSum = rows.reduce((sum, r) => sum + (Number(r.collected_amount) || 0), 0);
      const netPaid = fc?.net_settlement_paid ?? rowCollectedSum;
      const waiverPct = fc?.waiver_percentage ?? parseWaiverPctFromPlanName(first.plan_name);
      const waiverAmt = fc?.waiver_amount ?? 0;
      const excludedSaving = fc?.excluded_saving_amount ?? 0;
      const weekNums = fc?.foreclosed_week_numbers?.length
        ? fc.foreclosed_week_numbers
        : rows.map(r => r.week_number).filter(n => n != null);
      const rowIds = rows.map(r => r.id);

      grp.total_collected += netPaid;
      grp.foreclosure_collected += netPaid;
      grp.collections_count += 1;
      grp.schedule_ids.push(...rowIds);

      const centerObj = ensureCenter(grp, first.center_id, fc?.center_name || first.center_name);
      centerObj.collected += netPaid;
      centerObj.members.push({
        schedule_id: first.id,
        schedule_ids: rowIds,
        loan_id: fc?.loan_id || first.loan_id || null,
        member_id: fc?.member_id || first.member_id || null,
        member_no: fc?.member_no || (first.member_id && memberNoMap[String(first.member_id)]) || (first.member_id ? `LN-${first.member_id}` : null),
        member_name: fc?.member_name || first.member_name,
        amount: fc?.remaining_emi_gross ?? rows.reduce((sum, r) => sum + (Number(r.amount) || 0), 0),
        collected_amount: netPaid,
        emi_amount: netPaid,
        saving_amount: 0,
        excluded_saving_amount: excludedSaving,
        waiver_percentage: waiverPct,
        waiver_amount: waiverAmt,
        foreclosed_weeks_count: fc?.foreclosed_weeks_count || rows.length,
        foreclosed_week_numbers: weekNums,
        existing_saving_balance: fc?.existing_saving_balance ?? 0,
        status: 'Paid',
        is_foreclosure: true
      });
    });

    // Convert to array
    const result = Object.values(groupings).map(g => ({
      ...g,
      centers: Object.values(g.centers)
    })).sort((a, b) => b.scheduled_date.localeCompare(a.scheduled_date));

    res.json(result);
  } catch (error) {
    console.error('Pending receive fetch error:', error);
    res.status(500).json({ error: error.message });
  }
});

// Bulk receive for all centers under a staff for a specific date or explicit scheduleIds (transitions 'Paid'/'Partial' to 'Received')
app.put('/api/schedules/receive-staff-bulk', async (req, res) => {
  const { staffId, scheduledDate, managerId, scheduleIds } = req.body;
  const hasExplicitIds = Array.isArray(scheduleIds) && scheduleIds.length > 0;

  if (!staffId || (!scheduledDate && !hasExplicitIds)) {
    return res.status(400).json({ error: 'Missing staffId or scheduledDate' });
  }

  try {
    // 1. Find centers belonging to this staff
    const { data: centers } = await supabase
      .from('centers')
      .select('id')
      .eq('staff_id', staffId);

    if (!centers || centers.length === 0) {
      return res.json({ message: 'No centers found for this staff', count: 0 });
    }

    const centerIds = centers.map(c => c.id);

    // 2. Find matching Paid/Partial rows so we preserve existing collection timestamps (approved_at)
    let matchQuery = supabase
      .from('collection_schedules')
      .select('id, approved_at')
      .in('center_id', centerIds)
      .in('status', ['Paid', 'Partial']);

    if (hasExplicitIds) {
      matchQuery = matchQuery.in('id', scheduleIds.map(Number).filter(n => Number.isFinite(n) && n > 0));
    } else {
      matchQuery = matchQuery.eq('scheduled_date', scheduledDate);
    }

    const { data: matchingRows, error: matchErr } = await matchQuery;
    if (matchErr) throw matchErr;

    if (!matchingRows || matchingRows.length === 0) {
      return res.json({ message: 'No pending paid schedules to receive', count: 0 });
    }

    const updatedRows = await markSchedulesReceivedPreserveTimestamp(matchingRows, managerId || 'Manager');
    res.json({ message: `Staff collections received: ${updatedRows.length}`, count: updatedRows.length });
  } catch (error) {
    console.error('Staff bulk receive error:', error);
    res.status(500).json({ error: error.message });
  }
});



// Fetch members for a specific center (PD APPROVED ONLY)
app.get('/api/centers/:id/members', async (req, res) => {
  const { id } = req.params;
  try {
    // 1. Fetch PD verifications for this center
    const { data: allPDs, error: pdError } = await supabase
      .from('pd_verifications')
      .select('*')
      .eq('center_id', id);

    if (pdError) throw pdError;

    // 2. Filter for approved ones (Case-insensitive)
    const approvedPDs = (allPDs || []).filter(pd => {
      const status = String(pd.status || '').toUpperCase();
      const verified = String(pd.pd_verified).toLowerCase();
      return status === 'APPROVED' || verified === 'true';
    });

    const approvedMemberIds = approvedPDs.map(pd => Number(pd.member_id)).filter(Boolean);
    if (approvedMemberIds.length === 0) return res.json([]);

    // 3. Fetch members
    const { data: members, error: memError } = await supabase
      .from('members')
      .select('id, name, member_no')
      .in('id', approvedMemberIds);

    if (memError) throw memError;
    res.json(members);
  } catch (error) {
    console.error('Fetch center members error:', error);
    res.status(500).json({ error: error.message });
  }
});

// Fetch performance stats for each staff member
app.get('/api/staff/performance', cacheMiddleware(10), async (req, res) => {
  try {
    // 1. Fetch all staff members
    const { data: staffList, error: staffError } = await supabase
      .from('staff')
      .select('staff_id, name, role, mobile, branch');
    if (staffError) throw staffError;

    // 1b. Fetch all applicants to get their images
    const { data: applicants, error: appError } = await supabase
      .from('applicants')
      .select('mobile, image_url')
      .not('image_url', 'is', null);

    // Create a map for quick image lookup
    const imageMap = {};
    if (!appError && applicants) {
      applicants.forEach(a => {
        if (a.mobile) imageMap[a.mobile] = a.image_url;
      });
    }

    // 2. Fetch all centers and their assigned staff
    const { data: centers, error: centerError } = await supabase
      .from('centers')
      .select('id, staff_id');
    if (centerError) throw centerError;

    // 3. Fetch all pending collection schedules (up to today only) using fetchAll helper to get all branches/centers
    const today = new Date().toISOString().split('T')[0];
    let schedules;
    try {
      schedules = await fetchAll(() => 
        supabase
          .from('collection_schedules')
          .select('center_id, amount, status, plan_name')
          .neq('status', 'Received')
          .lte('scheduled_date', today)
      );
    } catch (colErr) {
      if (isMissingTableOrColError(colErr)) {
        schedules = await fetchAll(() => 
          supabase
            .from('collection_schedules')
            .select('center_id, amount')
            .neq('status', 'Received')
            .lte('scheduled_date', today)
        );
      } else {
        throw colErr;
      }
    }

    // 4. Aggregate performance data
    const staffPerformance = staffList
      .filter(s => s.role && s.role.trim().toLowerCase() === 'relationship officer') // ROBUST FILTER: Only Relationship Officers
      .map(staff => {
        // Find IDs of centers managed by this specific staff member
        const managedCenterIds = centers
          .filter(c => c.staff_id === staff.staff_id)
          .map(c => c.id);

        // Calculate total scheduled collection amount for those centers (excluding foreclosed schedules)
        const totalCollection = schedules
          .filter(s => managedCenterIds.includes(s.center_id) && !isForeclosedSchedule(s))
          .reduce((sum, s) => sum + (Number(s.amount) || 0), 0);

        return {
          ...staff,
          totalCollection,
          centerCount: managedCenterIds.length,
          image_url: imageMap[staff.mobile] || null // Attach image if found in applicants
        };
      });

    res.json(staffPerformance);
  } catch (error) {
    console.error('Staff Performance error:', error);
    res.status(500).json({ error: error.message });
  }
});

// Staff Daily Performance: per-staff today's regular EMI, regular savings, OD, penalty, advance, and grouped foreclosure settlements
app.get('/api/staff-daily-performance', cacheMiddleware(10), async (req, res) => {
  try {
    const date = req.query.date || getIstDateStr();
    const istStartIso = new Date(`${date}T00:00:00+05:30`).toISOString();
    const istEndIso = new Date(`${date}T23:59:59.999+05:30`).toISOString();

    // 1. Fetch all staff (RO only), centers, and foreclosures concurrently
    const [staffRes, centersRes, foreclosuresData] = await Promise.all([
      supabase.from('staff').select('staff_id, name, branch, role'),
      supabase.from('centers').select('id, name, staff_id'),
      fetchForeclosuresData({ syncIfTableExists: false }).catch(() => ({ records: [] }))
    ]);
    if (staffRes.error) throw staffRes.error;
    if (centersRes.error) throw centersRes.error;

    const staffList = staffRes.data || [];
    const centers = centersRes.data || [];
    const foreclosureRecords = foreclosuresData.records || [];
    const foreclosureByLoanId = {};
    foreclosureRecords.forEach(fc => {
      if (fc.loan_id) foreclosureByLoanId[String(fc.loan_id)] = fc;
    });

    // Helper: query collection_schedules with column fallback for older schemas
    const fetchSchedulesWithFallback = async (applyFilter) => {
      const columnSets = [
        'id, center_id, center_name, loan_id, member_id, member_name, amount, emi_amount, saving_amount, collected_amount, plan_name, status, scheduled_date, approved_at, week_number',
        'id, center_id, center_name, loan_id, member_id, member_name, amount, emi_amount, saving_amount, collected_amount, status, scheduled_date, approved_at, week_number',
        'id, center_id, center_name, loan_id, member_id, member_name, amount, collected_amount, status, scheduled_date, approved_at, week_number',
        'id, center_id, center_name, member_id, member_name, amount, collected_amount, status, scheduled_date, approved_at, week_number'
      ];
      let lastError = null;
      for (const cols of columnSets) {
        const resQuery = await applyFilter(supabase.from('collection_schedules').select(cols));
        if (!resQuery.error) return resQuery.data || [];
        lastError = resQuery.error;
        if (!/column|schema cache/i.test(resQuery.error.message || '')) break;
      }
      throw lastError;
    };

    // 3. Fetch regular schedules for selected date & other-date (OD / Advance / Foreclosed) schedules collected on selected IST date
    const [schedules, otherDateSchedules] = await Promise.all([
      fetchSchedulesWithFallback((q) => q.eq('scheduled_date', date)),
      fetchSchedulesWithFallback((q) =>
        q.neq('scheduled_date', date)
          .in('status', ['Paid', 'Received', 'Partial'])
          .gte('approved_at', istStartIso)
          .lte('approved_at', istEndIso)
      )
    ]);

    const seenScheduleIds = new Set();
    const allRelevantSchedules = [];
    [...schedules, ...otherDateSchedules].forEach(s => {
      if (!s || seenScheduleIds.has(s.id)) return;
      seenScheduleIds.add(s.id);
      allRelevantSchedules.push(s);
    });

    // 3b. Fetch loan amounts and member LN numbers (member_no)
    const toNumericIds = (vals) => [...new Set(vals.map(Number).filter(n => Number.isFinite(n) && n > 0))];
    const scheduleLoanIds = toNumericIds([
      ...allRelevantSchedules.map(s => s.loan_id),
      ...foreclosureRecords.map(fc => fc.loan_id)
    ]);
    const scheduleMemberIds = toNumericIds([
      ...allRelevantSchedules.map(s => s.member_id),
      ...foreclosureRecords.map(fc => fc.member_id)
    ]);
    const scheduleCenterIds = toNumericIds([
      ...allRelevantSchedules.map(s => s.center_id),
      ...foreclosureRecords.map(fc => fc.center_id)
    ]);
    const loanLookupIds = [...new Set([...scheduleLoanIds, ...scheduleMemberIds])];
    const normalizeName = (val) => String(val || '').trim().toLowerCase();

    const loanById = {};
    const loanByIdAndName = {};
    const loanByMemberCenterAndName = {};
    const loanByMemberAndName = {};
    const loanByMemberId = {};
    let fetchedLoans = [];

    if (loanLookupIds.length > 0) {
      const { data: loans, error: loansError } = await supabase
        .from('loans')
        .select('id, member_id, member_name, center_id, amount_sanctioned, scheme_name, is_saving_plan')
        .or(`id.in.(${loanLookupIds.join(',')}),member_id.in.(${loanLookupIds.join(',')})`);

      if (!loansError && loans) {
        fetchedLoans = loans;
        loans.forEach(l => {
          const nameKey = normalizeName(l.member_name);
          if (l.id) {
            loanById[String(l.id)] = l;
            if (nameKey) loanByIdAndName[`${l.id}_${nameKey}`] = l;
          }
          if (l.member_id) {
            if (l.center_id && nameKey) loanByMemberCenterAndName[`${l.member_id}_${l.center_id}_${nameKey}`] = l;
            if (nameKey) loanByMemberAndName[`${l.member_id}_${nameKey}`] = l;
            loanByMemberId[String(l.member_id)] = l;
          }
        });
      }
    }

    const memberLookupIds = toNumericIds([
      ...scheduleMemberIds,
      ...fetchedLoans.map(l => l.member_id)
    ]);
    const memberById = {};
    const memberByIdAndName = {};
    const memberByCenterAndName = {};

    if (memberLookupIds.length > 0 || scheduleCenterIds.length > 0) {
      let memQuery = supabase.from('members').select('id, center_id, name, member_no');
      if (memberLookupIds.length > 0 && scheduleCenterIds.length > 0) {
        memQuery = memQuery.or(`id.in.(${memberLookupIds.join(',')}),center_id.in.(${scheduleCenterIds.join(',')})`);
      } else if (memberLookupIds.length > 0) {
        memQuery = memQuery.in('id', memberLookupIds);
      } else {
        memQuery = memQuery.in('center_id', scheduleCenterIds);
      }

      const { data: membersData, error: membersError } = await memQuery;
      if (!membersError && membersData) {
        membersData.forEach(m => {
          const nameKey = normalizeName(m.name);
          if (m.id) {
            memberById[String(m.id)] = m;
            if (nameKey) memberByIdAndName[`${m.id}_${nameKey}`] = m;
          }
          if (m.center_id && nameKey) {
            memberByCenterAndName[`${m.center_id}_${nameKey}`] = m;
          }
        });
      }
    }

    const resolveScheduleMeta = (s) => {
      const nameKey = normalizeName(s.member_name);
      const matchedLoan =
        (s.loan_id && loanById[String(s.loan_id)]) ||
        (s.member_id && s.center_id && nameKey && loanByMemberCenterAndName[`${s.member_id}_${s.center_id}_${nameKey}`]) ||
        (s.member_id && nameKey && loanByMemberAndName[`${s.member_id}_${nameKey}`]) ||
        (s.member_id && nameKey && loanByIdAndName[`${s.member_id}_${nameKey}`]) ||
        (s.member_id && loanByMemberId[String(s.member_id)]) ||
        (s.member_id && loanById[String(s.member_id)]) ||
        null;

      const resolvedMemberId = matchedLoan?.member_id || s.member_id || null;
      const resolvedLoanId = s.loan_id || matchedLoan?.id || null;

      const candidateMemberById = s.member_id ? memberById[String(s.member_id)] : null;
      const matchedMember =
        (matchedLoan?.member_id && memberById[String(matchedLoan.member_id)]) ||
        (s.member_id && nameKey && memberByIdAndName[`${s.member_id}_${nameKey}`]) ||
        (s.center_id && nameKey && memberByCenterAndName[`${s.center_id}_${nameKey}`]) ||
        (candidateMemberById && (!nameKey || !candidateMemberById.name || normalizeName(candidateMemberById.name) === nameKey) ? candidateMemberById : null) ||
        null;

      const resolvedMemberNo =
        matchedMember?.member_no ||
        (resolvedMemberId ? `LN-${resolvedMemberId}` : resolvedLoanId ? `LN-${resolvedLoanId}` : null);

      return {
        resolvedLoanId,
        resolvedMemberId,
        resolvedMemberNo,
        totalLoan: Number(matchedLoan?.amount_sanctioned) || 0,
        matchedLoan
      };
    };

    // 4. Build center → staff map
    const centerToStaff = {};
    centers.forEach(c => { centerToStaff[c.id] = { staff_id: c.staff_id, center_name: c.name }; });

    // 5. Build staff lookup
    const staffMap = {};
    staffList
      .filter(s => s.role && s.role.trim().toLowerCase() === 'relationship officer')
      .forEach(s => {
        staffMap[s.staff_id] = {
          staff_id: s.staff_id,
          staff_name: s.name,
          branch: s.branch || 'N/A',
          target: 0,
          collected: 0,
          regular_emi_collected: 0,
          regular_saving_only: 0,
          regular_saving_collected: 0,
          regular_penalty: 0,
          regular_total_bills: 0,
          regular_paid_bills: 0,
          od_emi_collected: 0,
          od_saving_collected: 0,
          od_penalty: 0,
          od_collected: 0,
          od_bills_count: 0,
          advance_emi_collected: 0,
          advance_saving_collected: 0,
          advance_collected: 0,
          advance_bills_count: 0,
          foreclosure_collected: 0,
          foreclosure_bills_count: 0,
          pending_receive_ids: [],
          centers: {},
          od_bills: [],
          advance_bills: [],
          foreclosure_bills: []
        };
      });

    // Partition out foreclosed schedule rows so they NEVER inflate Regular Target, Regular Savings, or Advance Bills
    const regularSchedules = schedules.filter(s => !isForeclosedSchedule(s, foreclosureByLoanId));
    const otherDateNonForeclosed = otherDateSchedules.filter(s => !isForeclosedSchedule(s, foreclosureByLoanId));
    const foreclosedTodayRows = allRelevantSchedules.filter(s => {
      if (!isForeclosedSchedule(s, foreclosureByLoanId)) return false;
      const isPaidStatus = s.status === 'Paid' || s.status === 'Received' || s.status === 'Partial';
      if (!isPaidStatus) return false;
      const collectedIstDate = s.approved_at ? getIstDateStr(new Date(s.approved_at)) : null;
      return collectedIstDate ? collectedIstDate === date : s.scheduled_date === date;
    });

    // 6a. Aggregate regular non-foreclosed schedules for selected date
    regularSchedules.forEach(s => {
      const centerInfo = centerToStaff[s.center_id];
      if (!centerInfo || !centerInfo.staff_id) return;
      const sid = centerInfo.staff_id;
      if (!staffMap[sid]) return;

      const amt = Number(s.amount) || 0;
      const isPaidStatus = s.status === 'Paid' || s.status === 'Received' || s.status === 'Partial';
      const collectedIstDate = s.approved_at ? getIstDateStr(new Date(s.approved_at)) : null;
      const paidOnDifferentDate = isPaidStatus && Boolean(collectedIstDate) && collectedIstDate !== date;
      const isCollectedOnSelectedDate = isPaidStatus && !paidOnDifferentDate;
      const rawPaidAmt = isPaidStatus ? (Number(s.collected_amount) || amt) : 0;
      const collAmt = isCollectedOnSelectedDate ? rawPaidAmt : 0;
      const regPenalty = isCollectedOnSelectedDate ? Math.max(0, collAmt - amt) : 0;
      const basePaid = Math.max(0, collAmt - regPenalty);
      const hasSavingCol = s.saving_amount !== null && s.saving_amount !== undefined;
      const savingPart = isCollectedOnSelectedDate && hasSavingCol
        ? Math.min(basePaid, Number(s.saving_amount) || 0)
        : 0;
      const emiPart = Math.max(0, basePaid - savingPart);

      staffMap[sid].target += amt;
      staffMap[sid].collected += collAmt;
      staffMap[sid].regular_emi_collected += emiPart;
      staffMap[sid].regular_saving_only += savingPart;
      staffMap[sid].regular_saving_collected += savingPart;
      staffMap[sid].regular_penalty += regPenalty;
      staffMap[sid].regular_total_bills += 1;
      if (isCollectedOnSelectedDate) {
        staffMap[sid].regular_paid_bills += 1;
      }
      if (isCollectedOnSelectedDate && (s.status === 'Paid' || s.status === 'Partial')) {
        staffMap[sid].pending_receive_ids.push(s.id);
      }

      const cid = s.center_id;
      if (!staffMap[sid].centers[cid]) {
        staffMap[sid].centers[cid] = {
          center_id: cid,
          center_name: centerInfo.center_name || s.center_name || 'Unknown',
          target: 0,
          collected: 0,
          week_number: s.week_number || null,
          members: []
        };
      }
      staffMap[sid].centers[cid].target += amt;
      staffMap[sid].centers[cid].collected += collAmt;
      if (!staffMap[sid].centers[cid].week_number && s.week_number) {
        staffMap[sid].centers[cid].week_number = s.week_number;
      }

      const meta = resolveScheduleMeta(s);
      staffMap[sid].centers[cid].members.push({
        schedule_id: s.id,
        loan_id: meta.resolvedLoanId,
        member_id: meta.resolvedMemberId,
        member_no: meta.resolvedMemberNo,
        member_name: s.member_name,
        amount: amt,
        emi_amount: hasSavingCol ? (Number(s.emi_amount) || Math.max(0, amt - (Number(s.saving_amount) || 0))) : amt,
        saving_amount: Number(s.saving_amount) || 0,
        total_loan: meta.totalLoan,
        collected: collAmt,
        paid_other_date: paidOnDifferentDate ? collectedIstDate : null,
        paid_other_type: paidOnDifferentDate ? (collectedIstDate > date ? 'late' : 'advance') : null,
        actual_collected_amount: paidOnDifferentDate ? rawPaidAmt : collAmt,
        status: s.status
      });
    });

    // 6b. Aggregate OD (< date) & Advance (> date) non-foreclosed schedules collected on selected IST date
    const selectedDateMs = new Date(`${date}T00:00:00Z`).getTime();
    otherDateNonForeclosed.forEach(s => {
      const centerInfo = centerToStaff[s.center_id];
      if (!centerInfo || !centerInfo.staff_id) return;
      const sid = centerInfo.staff_id;
      if (!staffMap[sid]) return;

      const amt = Number(s.amount) || 0;
      const collAmt = Number(s.collected_amount) || amt;
      const dueDateMs = s.scheduled_date ? new Date(`${s.scheduled_date}T00:00:00Z`).getTime() : selectedDateMs;
      const isAdvance = s.scheduled_date > date;
      const meta = resolveScheduleMeta(s);
      const hasSavingCol = s.saving_amount !== null && s.saving_amount !== undefined;

      if (s.status === 'Paid' || s.status === 'Partial') {
        staffMap[sid].pending_receive_ids.push(s.id);
      }

      if (isAdvance) {
        const daysEarly = Math.max(1, Math.round((dueDateMs - selectedDateMs) / 86400000));
        const savingPart = hasSavingCol ? Math.min(collAmt, Number(s.saving_amount) || 0) : 0;
        const emiPart = Math.max(0, collAmt - savingPart);

        staffMap[sid].advance_emi_collected += emiPart;
        staffMap[sid].advance_saving_collected += savingPart;
        staffMap[sid].regular_saving_collected += savingPart;
        staffMap[sid].advance_collected += collAmt;
        staffMap[sid].advance_bills_count += 1;
        staffMap[sid].advance_bills.push({
          schedule_id: s.id,
          center_id: s.center_id,
          center_name: centerInfo.center_name || s.center_name || 'Unknown',
          loan_id: meta.resolvedLoanId,
          member_id: meta.resolvedMemberId,
          member_no: meta.resolvedMemberNo,
          member_name: s.member_name,
          scheduled_date: s.scheduled_date,
          week_number: s.week_number || null,
          amount: amt,
          emi_collected: emiPart,
          saving_amount: savingPart,
          collected: collAmt,
          total_loan: meta.totalLoan,
          days_early: daysEarly,
          status: s.status,
          collected_at: s.approved_at
        });
      } else {
        const penalty = Math.max(0, collAmt - amt);
        const basePaid = Math.max(0, collAmt - penalty);
        const savingPart = hasSavingCol ? Math.min(basePaid, Number(s.saving_amount) || 0) : 0;
        const emiCollected = Math.max(0, basePaid - savingPart);
        const daysLate = Math.max(0, Math.round((selectedDateMs - dueDateMs) / 86400000));

        staffMap[sid].od_emi_collected += emiCollected;
        staffMap[sid].od_saving_collected += savingPart;
        staffMap[sid].regular_saving_collected += savingPart;
        staffMap[sid].od_penalty += penalty;
        staffMap[sid].od_collected += collAmt;
        staffMap[sid].od_bills_count += 1;
        staffMap[sid].od_bills.push({
          schedule_id: s.id,
          center_id: s.center_id,
          center_name: centerInfo.center_name || s.center_name || 'Unknown',
          loan_id: meta.resolvedLoanId,
          member_id: meta.resolvedMemberId,
          member_no: meta.resolvedMemberNo,
          member_name: s.member_name,
          scheduled_date: s.scheduled_date,
          week_number: s.week_number || null,
          amount: amt,
          emi_collected: emiCollected,
          saving_amount: savingPart,
          penalty,
          collected: collAmt,
          total_loan: meta.totalLoan,
          days_late: daysLate,
          status: s.status,
          collected_at: s.approved_at
        });
      }
    });

    // 6c. Group foreclosed schedules by loan_id into ONE summary row per loan on selected IST date
    const foreclosedByLoanToday = {};
    foreclosedTodayRows.forEach(s => {
      const meta = resolveScheduleMeta(s);
      const loanKey = String(meta.resolvedLoanId || `${s.member_id}_${s.center_id}`);
      if (!foreclosedByLoanToday[loanKey]) {
        foreclosedByLoanToday[loanKey] = {
          loanId: meta.resolvedLoanId,
          meta,
          rows: []
        };
      }
      foreclosedByLoanToday[loanKey].rows.push(s);
    });

    const processedForeclosureLoanIds = new Set();

    Object.values(foreclosedByLoanToday).forEach(({ loanId, meta, rows }) => {
      rows.sort((a, b) => (a.week_number || 0) - (b.week_number || 0));
      const first = rows[0];
      const fc = loanId ? foreclosureByLoanId[String(loanId)] : null;
      const centerInfo = centerToStaff[first.center_id];
      const sid = centerInfo?.staff_id || fc?.foreclosed_by_staff_id;
      if (!sid || !staffMap[sid]) return;

      if (loanId) processedForeclosureLoanIds.add(String(loanId));

      const pendingRowIds = rows.filter(r => r.status === 'Paid' || r.status === 'Partial').map(r => r.id);
      if (pendingRowIds.length > 0) {
        staffMap[sid].pending_receive_ids.push(...pendingRowIds);
      }

      const rowCollectedSum = rows.reduce((sum, r) => sum + (Number(r.collected_amount) || 0), 0);
      const netPaid = fc?.net_settlement_paid ?? rowCollectedSum;
      const waiverPct = fc?.waiver_percentage ?? parseWaiverPctFromPlanName(first.plan_name);
      const waiverAmt = fc?.waiver_amount ?? 0;
      const remainingEmiGross = fc?.remaining_emi_gross ?? (netPaid + waiverAmt);
      const excludedSaving = fc?.excluded_saving_amount ?? 0;
      const latePenalty = fc?.late_penalty_amount ?? 0;
      const weekNums = fc?.foreclosed_week_numbers?.length
        ? fc.foreclosed_week_numbers
        : rows.map(r => r.week_number).filter(n => n != null);
      const allReceived = rows.every(r => r.status === 'Received');
      const managerStatus = allReceived ? 'VERIFIED' : (fc?.manager_status || 'PENDING_VERIFICATION');

      staffMap[sid].foreclosure_collected += netPaid;
      staffMap[sid].foreclosure_bills_count += 1;
      staffMap[sid].foreclosure_bills.push({
        loan_id: loanId,
        member_id: fc?.member_id || meta.resolvedMemberId,
        member_no: fc?.member_no || meta.resolvedMemberNo,
        member_name: fc?.member_name || first.member_name,
        center_id: fc?.center_id || first.center_id,
        center_name: fc?.center_name || centerInfo?.center_name || first.center_name || 'Unknown',
        amount_sanctioned: fc?.amount_sanctioned || meta.totalLoan || 0,
        scheme_name: fc?.scheme_name || meta.matchedLoan?.scheme_name || first.plan_name,
        is_saving_plan: fc?.is_saving_plan ?? Boolean(meta.matchedLoan?.is_saving_plan),
        total_weeks: fc?.total_weeks || 0,
        paid_weeks_before: fc?.paid_weeks_before || 0,
        foreclosed_weeks_count: fc?.foreclosed_weeks_count || rows.length,
        foreclosed_week_numbers: weekNums,
        remaining_emi_gross: remainingEmiGross,
        excluded_saving_amount: excludedSaving,
        late_penalty_amount: latePenalty,
        gross_settlement_amount: fc?.gross_settlement_amount ?? (remainingEmiGross + latePenalty),
        waiver_percentage: waiverPct,
        waiver_amount: waiverAmt,
        net_settlement_paid: netPaid,
        existing_saving_balance: fc?.existing_saving_balance ?? 0,
        payment_mode: fc?.payment_mode || 'Cash',
        remarks: fc?.remarks || null,
        foreclosed_by_staff_id: fc?.foreclosed_by_staff_id || sid,
        foreclosed_by_name: fc?.foreclosed_by_name || staffMap[sid].staff_name,
        foreclosed_at: fc?.foreclosed_at || first.approved_at,
        manager_status: managerStatus,
        verified_by: fc?.verified_by || null,
        verified_by_name: fc?.verified_by_name || null,
        verified_at: fc?.verified_at || null,
        manager_remarks: fc?.manager_remarks || null,
        status: allReceived ? 'Received' : 'Paid',
        schedule_ids: rows.map(r => r.id)
      });
    });

    // Also include any foreclosure record on this IST date that wasn't already covered by schedules
    foreclosureRecords.forEach(fc => {
      if (!fc.loan_id || processedForeclosureLoanIds.has(String(fc.loan_id))) return;
      if (fc.foreclosed_date_ist !== date) return;
      const centerInfo = fc.center_id ? centerToStaff[fc.center_id] : null;
      const sid = centerInfo?.staff_id || fc.foreclosed_by_staff_id;
      if (!sid || !staffMap[sid]) return;

      const netPaid = Number(fc.net_settlement_paid) || 0;
      staffMap[sid].foreclosure_collected += netPaid;
      staffMap[sid].foreclosure_bills_count += 1;
      staffMap[sid].foreclosure_bills.push({
        ...fc,
        status: fc.manager_status === 'VERIFIED' ? 'Received' : 'Paid'
      });
    });

    // 7. Format result
    const result = Object.values(staffMap)
      .filter(s => s.target > 0 || s.od_collected > 0 || s.advance_collected > 0 || s.foreclosure_collected > 0)
      .map(s => {
        const regularPrincipal = Math.max(0, s.collected - s.regular_penalty);
        const totalPenalty = s.regular_penalty + s.od_penalty;
        // Cash tally equation: Regular EMI + Regular Savings + OD EMI + Advance EMI + Penalty + Foreclosure Settlement = Total Cash
        const totalCollected =
          s.regular_emi_collected +
          s.regular_saving_collected +
          s.od_emi_collected +
          s.advance_emi_collected +
          totalPenalty +
          s.foreclosure_collected;
        const totalBillsEntered = s.regular_paid_bills + s.od_bills_count + s.advance_bills_count + s.foreclosure_bills_count;
        return {
          staff_id: s.staff_id,
          staff_name: s.staff_name,
          branch: s.branch,
          target: s.target,
          collected: s.collected,
          regular_collected: regularPrincipal,
          regular_emi_collected: s.regular_emi_collected,
          regular_saving_only: s.regular_saving_only,
          regular_saving_collected: s.regular_saving_collected,
          regular_penalty: s.regular_penalty,
          od_emi_collected: s.od_emi_collected,
          od_saving_collected: s.od_saving_collected,
          od_penalty: s.od_penalty,
          od_collected: s.od_collected,
          advance_emi_collected: s.advance_emi_collected,
          advance_saving_collected: s.advance_saving_collected,
          advance_collected: s.advance_collected,
          advance_bills_count: s.advance_bills_count,
          foreclosure_collected: s.foreclosure_collected,
          foreclosure_bills_count: s.foreclosure_bills_count,
          foreclosure_bills: s.foreclosure_bills,
          total_penalty: totalPenalty,
          total_collected: totalCollected,
          regular_total_bills: s.regular_total_bills,
          regular_paid_bills: s.regular_paid_bills,
          od_bills_count: s.od_bills_count,
          total_bills_entered: totalBillsEntered,
          pending_receive_ids: s.pending_receive_ids,
          pending: Math.max(0, s.target - s.collected),
          efficiency: s.target > 0 ? Math.round((s.collected / s.target) * 100) : 100,
          centers: Object.values(s.centers),
          od_bills: s.od_bills.sort((a, b) => (a.scheduled_date || '').localeCompare(b.scheduled_date || '')),
          advance_bills: s.advance_bills.sort((a, b) => (a.scheduled_date || '').localeCompare(b.scheduled_date || ''))
        };
      })
      .sort((a, b) => b.total_collected - a.total_collected || b.efficiency - a.efficiency);

    res.json({ date, staffPerformance: result });
  } catch (error) {
    console.error('Staff daily performance error:', error);
    res.status(500).json({ error: error.message });
  }
});

// Fetch all Saving Plan loans, STP, weekly savings progress, and ledger entries
app.get('/api/savings', cacheMiddleware(10), async (req, res) => {
  try {
    let { data: savingLoans, error: loanErr } = await supabase
      .from('loans')
      .select('id, member_id, member_name, center_id, center_name, staff_id, staff_name, mobile_no, amount_sanctioned, scheme_name, status, is_saving_plan, stp_amount, saving_per_week, total_saving, sanctioned_at, created_at')
      .or('is_saving_plan.eq.true,scheme_name.ilike.%saving%')
      .order('id', { ascending: false });

    if (loanErr && /column|schema cache/i.test(loanErr.message || '')) {
      const fb = await supabase
        .from('loans')
        .select('id, member_id, member_name, center_id, center_name, staff_id, staff_name, mobile_no, amount_sanctioned, scheme_name, status, sanctioned_at, created_at')
        .ilike('scheme_name', '%saving%')
        .order('id', { ascending: false });
      savingLoans = fb.data;
      loanErr = fb.error;
    }
    if (loanErr) throw loanErr;

    const loans = savingLoans || [];
    if (loans.length === 0) {
      return res.json({ members: [], summary: { totalMembers: 0, totalStp: 0, totalWeeklySaving: 0, totalWithdrawn: 0, netBalance: 0 }, sqlReady: true });
    }

    const loanIds = loans.map(l => l.id);
    const memberIds = loans.map(l => l.member_id).filter(Boolean);

    const [staffRes, centersRes, schedulesRes, ledgerRes, membersRes, foreclosuresData] = await Promise.all([
      supabase.from('staff').select('staff_id, branch, name'),
      supabase.from('centers').select('id, name, staff_id'),
      (async () => {
        let r = await supabase
          .from('collection_schedules')
          .select('id, loan_id, member_id, week_number, amount, saving_amount, plan_name, status, scheduled_date')
          .or(`loan_id.in.(${loanIds.join(',')}),member_id.in.(${loanIds.join(',')})`);
        if (r.error && isMissingTableOrColError(r.error)) {
          r = await supabase
            .from('collection_schedules')
            .select('id, member_id, week_number, amount, status, scheduled_date')
            .in('member_id', loanIds);
        }
        return r;
      })(),
      supabase.from('member_savings').select('*').in('loan_id', loanIds).order('created_at', { ascending: false }),
      memberIds.length > 0 ? supabase.from('members').select('id, member_no').in('id', memberIds) : Promise.resolve({ data: [] }),
      fetchForeclosuresData({ syncIfTableExists: false }).catch(() => ({ records: [] }))
    ]);

    const foreclosureByLoanId = {};
    (foreclosuresData.records || []).forEach(fc => {
      if (fc.loan_id) foreclosureByLoanId[String(fc.loan_id)] = fc;
    });

    const memberNoMap = {};
    (membersRes?.data || []).forEach(m => {
      if (m.id) memberNoMap[String(m.id)] = m.member_no;
    });

    const sqlReady = !(ledgerRes.error && /relation|does not exist|schema cache/i.test(ledgerRes.error.message || ''));

    const staffBranchMap = {};
    (staffRes.data || []).forEach(st => {
      if (st.staff_id) staffBranchMap[String(st.staff_id).trim().toLowerCase()] = st.branch || 'N/A';
    });

    const centerMap = {};
    (centersRes.data || []).forEach(c => {
      centerMap[c.id] = c;
    });

    const schedulesByLoan = {};
    (schedulesRes.data || []).forEach(s => {
      const key = String(s.loan_id || s.member_id);
      if (!schedulesByLoan[key]) schedulesByLoan[key] = [];
      schedulesByLoan[key].push(s);
    });

    const ledgerByLoan = {};
    (ledgerRes.data || []).forEach(entry => {
      const key = String(entry.loan_id);
      if (!ledgerByLoan[key]) ledgerByLoan[key] = [];
      ledgerByLoan[key].push(entry);
    });

    let totalStp = 0;
    let totalWeeklySaving = 0;
    let totalWithdrawn = 0;

    const members = loans.map(l => {
      const cInfo = centerMap[l.center_id] || {};
      const sid = l.staff_id || cInfo.staff_id;
      const branch = sid ? (staffBranchMap[String(sid).trim().toLowerCase()] || 'N/A') : 'N/A';
      const schs = schedulesByLoan[String(l.id)] || [];
      const ledger = ledgerByLoan[String(l.id)] || [];
      const fc = foreclosureByLoanId[String(l.id)] || null;
      const isForeclosedLoan = l.status === 'CLOSED' || Boolean(fc);

      // Only count non-foreclosed Received weeks with saving > 0 (future foreclosed weeks have saving_amount = 0)
      const receivedWeeks = schs.filter(s => {
        if (s.status !== 'Received') return false;
        if (isForeclosedSchedule(s, foreclosureByLoanId)) return false;
        if (s.saving_amount !== null && s.saving_amount !== undefined && Number(s.saving_amount) === 0) return false;
        return true;
      }).length;
      const savingPerWeek = Number(l.saving_per_week) || 100;
      const stpAmount = l.stp_amount !== undefined && l.stp_amount !== null ? Number(l.stp_amount) : 150;

      // Compute from ledger if available, else derive from Received non-foreclosed weeks
      const ledgerStp = ledger.filter(e => e.transaction_type === 'STP').reduce((sum, e) => sum + (Number(e.amount) || 0), 0);
      const ledgerWeekly = ledger.filter(e => e.transaction_type === 'WEEKLY_SAVING').reduce((sum, e) => sum + (Number(e.amount) || 0), 0);
      const ledgerWithdrawn = ledger.filter(e => e.transaction_type === 'WITHDRAWAL').reduce((sum, e) => sum + (Number(e.amount) || 0), 0);

      const effectiveStp = ledgerStp > 0 ? ledgerStp : stpAmount;
      const effectiveWeeklySaving = ledger.length > 0 ? ledgerWeekly : (receivedWeeks * savingPerWeek);
      const effectiveBalance = Math.max(0, effectiveWeeklySaving - ledgerWithdrawn);

      totalStp += effectiveStp;
      totalWeeklySaving += effectiveWeeklySaving;
      totalWithdrawn += ledgerWithdrawn;

      const resolvedMemberNo = memberNoMap[String(l.member_id)] || l.member_no || (l.member_id ? `LN-${l.member_id}` : `LN-${l.id}`);

      return {
        loan_id: l.id,
        member_id: l.member_id,
        member_no: resolvedMemberNo,
        member_name: l.member_name,
        mobile_no: l.mobile_no || null,
        center_id: l.center_id,
        center_name: l.center_name || cInfo.name || 'N/A',
        branch,
        staff_id: sid || 'N/A',
        staff_name: l.staff_name || 'N/A',
        scheme_name: l.scheme_name || (Number(l.amount_sanctioned) === 15000 ? '₹15,000 (Saving)' : Number(l.amount_sanctioned) === 13000 ? '₹13,000 (Saving)' : '₹10,000 (Saving)'),
        amount_sanctioned: Number(l.amount_sanctioned) || 10000,
        status: l.status,
        is_foreclosed: isForeclosedLoan,
        foreclosure_info: fc ? {
          waiver_percentage: fc.waiver_percentage,
          excluded_saving_amount: fc.excluded_saving_amount,
          foreclosed_at: fc.foreclosed_at,
          manager_status: fc.manager_status
        } : null,
        stp_amount: effectiveStp,
        saving_per_week: savingPerWeek,
        total_weeks: schs.length || (Number(l.amount_sanctioned) === 15000 ? 25 : Number(l.amount_sanctioned) === 13000 ? 20 : 15),
        paid_weeks: receivedWeeks,
        weekly_saving_collected: effectiveWeeklySaving,
        withdrawn_amount: ledgerWithdrawn,
        saving_balance: effectiveBalance,
        ledger
      };
    });

    res.json({
      members,
      summary: {
        totalMembers: members.length,
        totalStp,
        totalWeeklySaving,
        totalWithdrawn,
        netBalance: Math.max(0, totalWeeklySaving - totalWithdrawn)
      },
      sqlReady
    });
  } catch (error) {
    console.error('Savings fetch error:', error);
    res.status(500).json({ error: error.message });
  }
});

// Record a manual Saving or Withdrawal or STP transaction
app.post('/api/savings/transaction', async (req, res) => {
  const { loanId, memberId, memberName, centerId, centerName, transactionType, amount, notes, staffId } = req.body;
  const numAmount = Number(amount);

  if (!loanId || !transactionType || !numAmount || numAmount <= 0) {
    return res.status(400).json({ error: 'Valid loanId, transactionType, and positive amount are required.' });
  }

  if (!['STP', 'WEEKLY_SAVING', 'WITHDRAWAL'].includes(transactionType)) {
    return res.status(400).json({ error: 'Invalid transactionType.' });
  }

  try {
    const { data, error } = await supabase
      .from('member_savings')
      .insert([{
        loan_id: Number(loanId),
        member_id: memberId ? Number(memberId) : null,
        member_name: memberName || 'Unknown',
        center_id: centerId ? Number(centerId) : null,
        center_name: centerName || null,
        transaction_type: transactionType,
        amount: numAmount,
        notes: notes || null,
        created_by: staffId || 'Manager'
      }])
      .select()
      .single();

    if (error) throw error;

    // Recompute loans.total_saving
    const { data: ledger } = await supabase
      .from('member_savings')
      .select('transaction_type, amount')
      .eq('loan_id', Number(loanId));

    if (ledger) {
      const netSaving = ledger.reduce((sum, r) => {
        if (r.transaction_type === 'WEEKLY_SAVING') return sum + (Number(r.amount) || 0);
        if (r.transaction_type === 'WITHDRAWAL') return sum - (Number(r.amount) || 0);
        return sum;
      }, 0);
      await supabase
        .from('loans')
        .update({ total_saving: Math.max(0, netSaving) })
        .eq('id', Number(loanId));
    }

    flushCache();
    res.json({ message: 'Transaction recorded successfully', transaction: data });
  } catch (error) {
    console.error('Savings transaction error:', error);
    res.status(500).json({ error: error.message });
  }
});

app.listen(PORT, () => {
  console.log(`Manager Control Backend running on port ${PORT}`);
});
