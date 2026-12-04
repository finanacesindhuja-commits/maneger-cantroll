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

// Fetch stats for the dashboard and sidebar indicators
app.get('/api/stats', cacheMiddleware(10), async (req, res) => {
  try {
    const data = await coalesceRequest('stats', async () => {
      const startOfMonth = new Date();
      startOfMonth.setDate(1);
      startOfMonth.setHours(0, 0, 0, 0);
      const today = new Date().toISOString().split('T')[0];

      const [loansRes, pdRes, schedulesRes] = await Promise.all([
        supabase.from('loans').select('center_id, member_id, status, amount_sanctioned, credited_at, disbursement_app_status'),
        supabase.from('pd_verifications').select('member_id').or('status.ilike.APPROVED,pd_verified.eq.true'),
        supabase.from('collection_schedules').select('center_id, amount, collected_amount, status, scheduled_date')
      ]);

      if (loansRes.error) throw loansRes.error;
      if (pdRes.error) throw pdRes.error;
      if (schedulesRes.error) throw schedulesRes.error;

      const allLoans = loansRes.data || [];
      const pdData = pdRes.data || [];
      const allSchedules = schedulesRes.data || [];

      // Filter and compute in memory
      const creditedLoans = allLoans.filter(l => 
        ['CREDITED', 'DISBURSED', 'COMPLETED', 'ARCHIVED'].includes(l.status) && 
        l.credited_at >= startOfMonth.toISOString()
      );
      const pendingLoans = allLoans.filter(l => 
        l.disbursement_app_status === 'READY' && 
        l.status !== 'CREDITED' && 
        l.status !== 'COMPLETED'
      );
      const readyForPdLoansRaw = allLoans.filter(l => l.status === 'READY FOR PD' || l.status === 'VERIFIED');
      const psLoans = allLoans.filter(l => l.status === 'APPROVED');
      const crLoans = allLoans.filter(l => l.status === 'CREDITED');

      const totalCredited = creditedLoans.reduce((sum, l) => sum + (Number(l.amount_sanctioned) || 0), 0);
      const pendingDisbursement = pendingLoans.reduce((sum, l) => sum + (Number(l.amount_sanctioned) || 0), 0);

      const approvedMemberIds = new Set(pdData.map(pd => String(pd.member_id)).filter(Boolean));

      // Include both READY FOR PD and VERIFIED loans as ready for sanction
      const readyLoans = readyForPdLoansRaw.filter(l => approvedMemberIds.has(String(l.member_id)) || l.status === 'VERIFIED');
      const readyForPdLoansCount = readyLoans.length;
      const readyForPdCenterIds = readyLoans.map(l => l.center_id);

      const approvedMemberCount = psLoans.length;
      const memberCount = approvedMemberCount + readyForPdLoansCount;

      const pendingSanctionCenters = [...new Set([...psLoans.map(l => l.center_id), ...readyForPdCenterIds].filter(Boolean))].length;

      const scheduledCenterIds = new Set(allSchedules.map(s => s.center_id).filter(Boolean));
      const pendingScheduleCenters = [...new Set(crLoans.map(l => l.center_id).filter(Boolean))]
        .filter(id => !scheduledCenterIds.has(id)).length;

      const pendingCollectionCount = allSchedules.filter(s => s.status !== 'Received' && s.scheduled_date === today).length;
      const missingAmount = allSchedules.filter(s => s.status !== 'Received' && s.scheduled_date <= today)
        .reduce((sum, s) => {
          const penalty = getPenalty(s.scheduled_date, s.status);
          const due = Math.max(0, (Number(s.amount) || 0) + penalty - (Number(s.collected_amount) || 0));
          return sum + due;
        }, 0);
      const unpaidAmount = allSchedules.filter(s => s.status !== 'Received' && s.status !== 'Paid' && s.scheduled_date <= today)
        .reduce((sum, s) => {
          const due = Math.max(0, (Number(s.amount) || 0) - (Number(s.collected_amount) || 0));
          return sum + due;
        }, 0);
      const pendingReceiptCount = allSchedules.filter(s => s.status === 'Paid').length;
      const pendingReceiptAmount = allSchedules.filter(s => s.status === 'Paid')
        .reduce((sum, s) => sum + (Number(s.collected_amount) || Number(s.amount) || 0), 0);

      return {
        totalDisbursed: totalCredited,
        pendingDisbursement: pendingDisbursement,
        totalApprovedMembers: memberCount || 0,
        pendingSanctionCount: pendingSanctionCenters,
        pendingScheduleCount: pendingScheduleCenters,
        pendingCollectionCount: pendingCollectionCount || 0,
        missingAmount: missingAmount,
        unpaidAmount: unpaidAmount,
        pendingReceiptCount: pendingReceiptCount || 0,
        pendingReceiptAmount: pendingReceiptAmount || 0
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


// New Endpoint: Track all sanctioned centers and their disbursement status
app.get('/api/loans/track-disbursement', cacheMiddleware(10), async (req, res) => {
  try {
    // 1. Fetch PD verifications that are approved
    const { data: pdData } = await supabase
      .from('pd_verifications')
      .select('member_id')
      .or('status.ilike.APPROVED,pd_verified.eq.true');
    const approvedMemberIds = new Set((pdData || []).map(pd => String(pd.member_id)).filter(Boolean));

    // 2. Fetch loans in 'APPROVED', 'READY FOR PD', 'SANCTIONED', or 'CREDITED' state
    const { data, error } = await supabase
      .from('loans')
      .select('center_id, status, amount_sanctioned, member_id, scheme_name, disbursement_app_status')
      .in('status', ['APPROVED', 'READY FOR PD', 'SANCTIONED', 'CREDITED']);

    if (error) throw error;

    // Filter out 'READY FOR PD' loans that are not approved by PD verification
    const filteredLoans = (data || []).filter(l => {
      if (l.status === 'READY FOR PD') {
        return approvedMemberIds.has(String(l.member_id));
      }
      return true;
    });

    // Group by center
    const centerGroups = filteredLoans.reduce((acc, l) => {
      const cid = l.center_id;
      if (!cid) return acc;

      if (!acc[cid]) {
        acc[cid] = {
          centerId: cid,
          totalAmount: 0,
          status: 'Stored',
          members: 0,
          scheme: l.scheme_name || 'N/A',
          dbStatus: l.disbursement_app_status
        };
      }
      acc[cid].members += 1;

      // Determine display status based on database columns
      let currentStatus = 'Stored';
      if (l.status === 'APPROVED' || l.status === 'READY FOR PD') {
        currentStatus = 'Pending Sanction';
      } else if (l.status === 'DISBURSED') {
        currentStatus = 'Active & Scheduled';
      } else if (l.status === 'CREDITED') {
        currentStatus = 'Credited';
      } else if (l.disbursement_app_status === 'READY') {
        currentStatus = 'Sent (Waiting Credit)';
      } else {
        currentStatus = 'Stored';
      }

      // Priority ordering for center status (display most urgent state)
      const statusPriority = {
        'Pending Sanction': 4,
        'Stored': 3,
        'Sent (Waiting Credit)': 2,
        'Credited': 1,
        'Active & Scheduled': 0
      };

      if (!acc[cid].currentStatusPriority || statusPriority[currentStatus] > acc[cid].currentStatusPriority) {
        acc[cid].status = currentStatus;
        acc[cid].currentStatusPriority = statusPriority[currentStatus];
      }

      // Accumulate the amount sanctioned (for APPROVED/READY FOR PD, this is null/0)
      acc[cid].totalAmount += (Number(l.amount_sanctioned) || 0);

      // Map scheme name
      if (acc[cid].status === 'Pending Sanction') {
        acc[cid].scheme = 'Waiting Sanction';
      } else if (l.scheme_name) {
        acc[cid].scheme = l.scheme_name;
      }

      return acc;
    }, {});

    if (Object.keys(centerGroups).length === 0) {
      return res.json([]);
    }

    // Fetch center mapping to get staff_id, then staff to get branch
    const { data: centerDetails } = await supabase
      .from('centers')
      .select('id, name, staff_id')
      .in('id', Object.keys(centerGroups));

    const { data: staffList } = await supabase
      .from('staff')
      .select('staff_id, branch');

    const staffBranchMap = {};
    if (staffList) staffList.forEach(s => staffBranchMap[s.staff_id] = s.branch);

    const result = Object.values(centerGroups).map(g => {
      const center = centerDetails?.find(cn => cn.id === g.centerId);
      return {
        ...g,
        centerName: center?.name || 'Unknown',
        branch: staffBranchMap[center?.staff_id] || 'N/A'
      };
    });

    res.json(result);
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

// Fetch the sanctioned amount for a center (from the latest credited loan)
app.get('/api/centers/:id/sanctioned-amount', async (req, res) => {
  const { id } = req.params;
  try {
    const { data, error } = await supabase
      .from('loans')
      .select('amount_sanctioned')
      .eq('center_id', id)
      .eq('disbursement_status', 'CREDITED')
      .order('credited_at', { ascending: false })
      .limit(1)
      .single();

    if (error) throw error;
    res.json({ amount: data?.amount_sanctioned || 0 });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

// 1. Fetch loans that are APPROVED (by PD) but NOT YET SANCTIONED (by Manager)
app.get('/api/loans/sanction-queue', cacheMiddleware(10), async (req, res) => {
  try {
    const [pdData, approvedLoans, readyLoansRaw] = await Promise.all([
      fetchAll(() => 
        supabase
          .from('pd_verifications')
          .select('member_id')
          .or('status.ilike.APPROVED,pd_verified.eq.true')
      ),
      fetchAll(() => 
        supabase
          .from('loans')
          .select('*, members(member_no)')
          .eq('status', 'APPROVED')
      ),
      fetchAll(() => 
        supabase
          .from('loans')
          .select('*, members(member_no)')
          .eq('status', 'READY FOR PD')
      )
    ]);

    const approvedMemberIds = new Set((pdData || []).map(pd => String(pd.member_id)).filter(Boolean));

    // Filter in-memory
    const readyLoans = (readyLoansRaw || []).filter(l => approvedMemberIds.has(String(l.member_id)));

    const loans = [...(approvedLoans || []), ...readyLoans];

    const formatted = loans.map(l => ({
      ...l,
      member_no: l.members?.member_no || l.id
    }));

    res.json(formatted);
  } catch (error) {
    console.error('Sanction queue error:', error);
    res.status(500).json({ error: error.message });
  }
});

// 2. Sanction all loans in a center (Step 1 of Manager Workflow)
app.post('/api/centers/:id/sanction', async (req, res) => {
  const { id } = req.params;
  const { amountSanctioned, schemeName, staffId, isSavingPlan, stpAmount, savingPerWeek } = req.body;
  try {
    // Get all PD-verified members for this center (APPROVED or VERIFIED or pd_verified=true)
    const { data: pdData } = await supabase
      .from('pd_verifications')
      .select('member_id')
      .eq('center_id', id)
      .or('status.ilike.APPROVED,status.ilike.VERIFIED,pd_verified.eq.true');
    const approvedMemberIds = (pdData || []).map(pd => Number(pd.member_id)).filter(Boolean);

    // Fetch loans with status APPROVED
    const { data: alreadyApprovedLoans, error: err1 } = await supabase
      .from('loans')
      .select('id')
      .eq('center_id', id)
      .eq('status', 'APPROVED');
    if (err1) throw err1;

    // Fetch loans with status READY FOR PD or VERIFIED (both are PD-complete states)
    const { data: readyAndVerifiedLoans, error: err2 } = await supabase
      .from('loans')
      .select('id')
      .eq('center_id', id)
      .in('status', ['READY FOR PD', 'VERIFIED']);
    if (err2) throw err2;

    // Combine all sanctionable loans
    const allSanctionableLoans = [
      ...(alreadyApprovedLoans || []),
      ...(readyAndVerifiedLoans || [])
    ];

    // Remove duplicates by id
    const seen = new Set();
    const approvedLoans = allSanctionableLoans.filter(l => {
      if (seen.has(l.id)) return false;
      seen.add(l.id);
      return true;
    });

    if (approvedLoans.length === 0) {
      return res.status(404).json({ error: 'No PD-Approved loans found for this center. Loans must be in APPROVED, VERIFIED, or READY FOR PD status.' });
    }

    const loanIds = approvedLoans.map(l => l.id);
    const isSaving = Boolean(isSavingPlan) || String(schemeName || '').toLowerCase().includes('saving');
    const resolvedStp = isSaving ? (stpAmount !== undefined && stpAmount !== '' ? Number(stpAmount) : 150) : 0;
    const resolvedSavingPerWeek = isSaving ? (savingPerWeek !== undefined && savingPerWeek !== '' ? Number(savingPerWeek) : 100) : 0;

    const baseUpdate = {
      status: 'SANCTIONED',
      amount_sanctioned: amountSanctioned,
      scheme_name: schemeName,
      sanctioned_at: new Date().toISOString(),
      disbursement_app_status: 'STORED'
    };

    // Bulk update to SANCTIONED (include Saving/STP columns, fallback gracefully if SQL migration not run yet)
    let { data, error } = await supabase
      .from('loans')
      .update({
        ...baseUpdate,
        is_saving_plan: isSaving,
        stp_amount: resolvedStp,
        saving_per_week: resolvedSavingPerWeek,
        total_saving: 0
      })
      .in('id', loanIds)
      .select();

    if (error && /column|schema cache/i.test(error.message || '')) {
      console.warn('Saving columns missing in loans table, falling back to base sanction update:', error.message);
      const fallbackRes = await supabase
        .from('loans')
        .update(baseUpdate)
        .in('id', loanIds)
        .select();
      data = fallbackRes.data;
      error = fallbackRes.error;
    }

    if (error) throw error;

    // Record STP entry in member_savings ledger if Saving Plan and STP > 0
    if (isSaving && resolvedStp > 0 && Array.isArray(data) && data.length > 0) {
      try {
        const stpRows = data.map(l => ({
          loan_id: l.id,
          member_id: l.member_id || null,
          member_name: l.member_name || l.person_name || 'Unknown',
          center_id: l.center_id || Number(id),
          center_name: l.center_name || null,
          transaction_type: 'STP',
          amount: resolvedStp,
          notes: `Initial STP deduction on ${schemeName}`,
          created_by: staffId || 'Manager'
        }));
        const { error: stpErr } = await supabase.from('member_savings').insert(stpRows);
        if (stpErr) console.warn('Could not insert STP into member_savings (run add_saving_plan_setup.sql):', stpErr.message);
      } catch (stpEx) {
        console.warn('STP ledger insert skipped:', stpEx.message);
      }
    }

    flushCache();
    res.json({ message: `Successfully sanctioned ${data.length} loans. Stored in Supabase.`, count: data.length });
  } catch (error) {
    console.error('Bulk sanction error:', error);
    res.status(500).json({ error: error.message });
  }
});

// New Endpoint: Send a sanctioned center to the disbursement app
app.post('/api/centers/:id/send-to-disbursement', async (req, res) => {
  const { id } = req.params;
  try {
    const { data, error } = await supabase
      .from('loans')
      .update({ disbursement_app_status: 'READY' })
      .eq('center_id', id)
      .eq('status', 'SANCTIONED');

    if (error) throw error;
    res.json({ message: 'Scheme sent to Disbursement app successfully' });
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

// Update center meeting day
app.put('/api/centers/:id', async (req, res) => {
  const { id } = req.params;
  const { meeting_day } = req.body;
  try {
    const { data, error } = await supabase
      .from('centers')
      .update({ meeting_day })
      .eq('id', id)
      .select()
      .single();

    if (error) throw error;
    res.json(data);
  } catch (error) {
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
        staff_id: staffId ? String(staffId).trim() : 'N/A',
        staff_name: info?.name || 'Unknown',
        branch: info?.branch || 'N/A',
        mobile_no: loan?.mobile_no || null,
        nominee_name: loan?.nominee_name || null,
        nominee_mobile: loan?.nominee_mobile || null,
        nominee_relationship: loan?.nominee_relationship || null,
        penalty: getPenalty(s.scheduled_date, s.status)
      };
    });

    res.json(enriched);
  } catch (error) {
    console.error('Schedule enrichment critical error:', error);
    res.status(500).json({ error: error.message });
  }
});

const GOVT_HOLIDAYS_2026 = [
  '2026-01-01', // New Year's Day
  '2026-01-15', // Pongal
  '2026-01-16', // Thiruvalluvar Day
  '2026-01-17', // Uzhavar Thirunal
  '2026-01-26', // Republic Day
  '2026-02-01', // Thai Poosam
  '2026-03-19', // Telugu New Year's Day
  '2026-03-21', // Ramzan (Id-ul-Fitr)
  '2026-03-31', // Mahavir Jayanti
  '2026-04-03', // Good Friday
  '2026-04-14', // Tamil New Year / Dr. Ambedkar Jayanti
  '2026-05-01', // May Day
  '2026-05-28', // Bakrid (Id-ul-Zuha)
  '2026-06-26', // Muharram
  '2026-08-15', // Independence Day
  '2026-08-26', // Milad-un-Nabi
  '2026-09-04', // Krishna Jayanti
  '2026-09-14', // Vinayakar Chathurthi
  '2026-10-02', // Gandhi Jayanti
  '2026-10-18', // Ayutha Pooja
  '2026-10-19', // Vijaya Dashami
  '2026-11-08', // Deepavali
  '2026-12-25'  // Christmas Day
];

// Create a new collection schedule (Supports Multi-Week Plans & Grouping)
app.post('/api/schedules', async (req, res) => {
  const { centerId, centerName, scheduledDate, amount } = req.body;
  const amtStr = String(amount);

  // Define Loan Plans
  const loanPlans = {
    "10000": {
      name: "₹10,000 (12-Week Plan)",
      weeks: 12,
      amounts: [1100, 1100, 1100, 1100, 1080, 1080, 1080, 1080, 1070, 1070, 1070, 1070]
    },
    "11000": {
      name: "₹11,000 (15-Week Plan)",
      weeks: 15,
      amounts: [
        1050, 1050, 1050, 1050,
        1020, 1020, 1020, 1020,
        960, 960, 960, 960,
        940, 940, 940
      ]
    },
    "12000": {
      name: "₹12,000 (16-Week Plan)",
      weeks: 16,
      amounts: [
        1050, 1050, 1050, 1050,
        1020, 1020, 1020, 1020,
        980, 980, 980, 980,
        950, 950, 950, 950
      ]
    },
    "13000": {
      name: "₹13,000 (18-Week Plan)",
      weeks: 18,
      amounts: [
        1050, 1050, 1050, 1050,
        1020, 1020, 1020, 1020,
        990, 990, 990, 990,
        970, 970, 970, 970,
        940, 940
      ]
    },
    "15000": {
      name: "₹15,000 (22-Week Plan)",
      weeks: 22,
      amounts: [
        1000, 1000, 1000, 1000,
        980, 980, 980, 980,
        960, 960, 960, 960,
        940, 940, 940, 940,
        920, 920, 920, 920,
        900, 900
      ]
    }
  };

  // Dedicated Plans for Saving Schemes:
  // ₹10,000 (Saving): 15 weeks, ₹890 EMI + ₹100 Saving = ₹990/week
  // ₹13,000 (Saving): 20 weeks, ₹890 EMI + ₹100 Saving = ₹990/week
  // ₹15,000 (Saving): 25 weeks, ₹890 EMI + ₹100 Saving = ₹990/week
  const savingPlans = {
    "10000": {
      name: "₹10,000 (Saving)",
      weeks: 15,
      emiPerWeek: 890,
      savingPerWeek: 100,
      amounts: Array(15).fill(990)
    },
    "13000": {
      name: "₹13,000 (Saving)",
      weeks: 20,
      emiPerWeek: 890,
      savingPerWeek: 100,
      amounts: Array(20).fill(990)
    },
    "15000": {
      name: "₹15,000 (Saving)",
      weeks: 25,
      emiPerWeek: 890,
      savingPerWeek: 100,
      amounts: Array(25).fill(990)
    }
  };
  const saving10kPlan = savingPlans["10000"];
  const saving13kPlan = savingPlans["13000"];
  const saving15kPlan = savingPlans["15000"];

  try {
    // 0. Fetch custom holidays from Supabase to merge with fallback list
    let dbHolidays = [];
    try {
      const { data: hData, error: hError } = await supabase
        .from('holidays')
        .select('holiday_date');
      if (!hError && hData) {
        dbHolidays = hData.map(h => h.holiday_date);
      }
    } catch (hErr) {
      console.warn('Could not fetch custom holidays from DB, using fallback list:', hErr.message);
    }

    const isHoliday = (dateStr) => {
      return GOVT_HOLIDAYS_2026.includes(dateStr) || dbHolidays.includes(dateStr);
    };

    const weekdaysArr = ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'];

    const getAdjustedDate = (baseDate) => {
      let tempDate = new Date(baseDate);
      while (true) {
        const year = tempDate.getFullYear();
        const month = String(tempDate.getMonth() + 1).padStart(2, '0');
        const day = String(tempDate.getDate()).padStart(2, '0');
        const dateStr = `${year}-${month}-${day}`;
        const dayOfWeek = tempDate.getDay(); // 0 = Sunday

        if (dayOfWeek === 0 || isHoliday(dateStr)) {
          // Shift 1 day before
          tempDate.setDate(tempDate.getDate() - 1);
        } else {
          return {
            dateStr,
            dayName: weekdaysArr[dayOfWeek]
          };
        }
      }
    };

    // 1. Get all eligible loans for this center that are in 'CREDITED' state
    let { data: loansToActivate, error: loanFetchError } = await supabase
      .from('loans')
      .select('id, member_id, member_name, amount_sanctioned, scheme_name, is_saving_plan, saving_per_week')
      .eq('center_id', Number(centerId))
      .eq('status', 'CREDITED');

    if (loanFetchError && /column|schema cache/i.test(loanFetchError.message || '')) {
      const fallbackLoansRes = await supabase
        .from('loans')
        .select('id, member_id, member_name, amount_sanctioned, scheme_name')
        .eq('center_id', Number(centerId))
        .eq('status', 'CREDITED');
      loansToActivate = fallbackLoansRes.data;
      loanFetchError = fallbackLoansRes.error;
    }

    if (loanFetchError) throw loanFetchError;

    // 2. Update their status to DISBURSED
    if (loansToActivate && loansToActivate.length > 0) {
      const loanIds = loansToActivate.map(l => l.id);
      const { error: activeError } = await supabase
        .from('loans')
        .update({ status: 'DISBURSED' })
        .in('id', loanIds);

      if (activeError) console.error('Activation error during scheduling:', activeError);
    }

    // 3. Update Center Meeting Day based on the selected date
    const centerDate = new Date(scheduledDate);
    const centerMeetingDay = weekdaysArr[centerDate.getDay()];

    await supabase
      .from('centers')
      .update({ meeting_day: centerMeetingDay })
      .eq('id', Number(centerId));

    // 4. Generate Weekly Collections PER MEMBER as 'Approved'
    const results = [];
    const errors = [];
    let supportsScheduleSavingCols = true;

    // Loop through each member
    for (const loan of (loansToActivate || [])) {
      const memberAmount = Number(loan.amount_sanctioned) || 10000;
      const isSavingLoan = Boolean(loan.is_saving_plan) || String(loan.scheme_name || '').toLowerCase().includes('saving');

      let memberPlan;
      let multiplier = 1;
      let iterations = 12;
      let weeklySaving = 0;

      if (isSavingLoan) {
        const is15k = memberAmount === 15000 || String(loan.scheme_name || '').includes('15000') || String(loan.scheme_name || '').includes('15,000');
        const is13k = memberAmount === 13000 || String(loan.scheme_name || '').includes('13000') || String(loan.scheme_name || '').includes('13,000');
        memberPlan = is15k ? saving15kPlan : is13k ? saving13kPlan : saving10kPlan;
        iterations = memberPlan.weeks; // 25 weeks for 15k, 20 weeks for 13k, 15 weeks for 10k
        multiplier = 1;
        weeklySaving = Number(loan.saving_per_week) || memberPlan.savingPerWeek;
      } else if (loanPlans[String(memberAmount)]) {
        // If there's an exact plan match (e.g. 10000, 12000), use its exact amounts
        memberPlan = loanPlans[String(memberAmount)];
        iterations = memberPlan.weeks;
        multiplier = 1; // Exact match, no scaling needed
      } else {
        // Fallback to 10k plan scaled up
        memberPlan = loanPlans["10000"];
        iterations = 12;
        multiplier = memberAmount / 10000;
      }

      // Generate all weeks for this specific member
      for (let i = 0; i < iterations; i++) {
        const baseDate = new Date(scheduledDate);
        baseDate.setDate(baseDate.getDate() + (i * 7));

        const adjusted = getAdjustedDate(baseDate);
        const finalSchDate = adjusted.dateStr;
        const scheduledDayName = adjusted.dayName;

        // Calculate member-specific installment for this week
        const currentAmount = memberPlan.amounts[i] * multiplier;
        const currentSaving = isSavingLoan ? weeklySaving : 0;
        const currentEmi = isSavingLoan ? Math.max(0, currentAmount - currentSaving) : currentAmount;

        const baseRow = {
          center_id: Number(centerId),
          center_name: centerName,
          loan_id: loan.id,
          member_id: loan.member_id || loan.id,
          member_name: loan.member_name,
          week_number: i + 1,
          scheduled_date: finalSchDate,
          scheduled_day: scheduledDayName,
          amount: currentAmount,
          status: 'Approved'
        };

        let insertRes;
        if (supportsScheduleSavingCols) {
          insertRes = await supabase
            .from('collection_schedules')
            .insert([{
              ...baseRow,
              emi_amount: currentEmi,
              saving_amount: currentSaving,
              plan_name: memberPlan.name
            }])
            .select()
            .single();

          if (insertRes.error && /column|schema cache/i.test(insertRes.error.message || '')) {
            supportsScheduleSavingCols = false;
            insertRes = await supabase
              .from('collection_schedules')
              .insert([baseRow])
              .select()
              .single();
          }
        } else {
          insertRes = await supabase
            .from('collection_schedules')
            .insert([baseRow])
            .select()
            .single();
        }

        if (insertRes.error) {
          console.error('Insert error:', insertRes.error);
          errors.push(insertRes.error.message);
        } else {
          results.push(insertRes.data);
        }
      }
    }

    flushCache();
    res.json({
      message: `Center Activated! Generated ${results.length} member-level schedules for ${centerMeetingDay}s.`,
      count: results.length,
      errors: errors.length > 0 ? errors : null
    });

  } catch (error) {
    console.error('SCHEDULE CREATE CRITICAL ERROR:', error);
    res.status(500).json({ error: error.message });
  }
});


// Approve a collection schedule (Supports Bulk Approval via plan_id)
app.put('/api/schedules/:id/approve', async (req, res) => {
  const { id } = req.params;
  const { staffId } = req.body;
  try {
    const { data, error } = await supabase
      .from('collection_schedules')
      .update({
        status: 'Approved',
        approved_at: new Date().toISOString(),
        approved_by: staffId
      })
      .eq('id', id)
      .select();

    if (error) throw error;
    res.json(data);
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

// Reject a collection schedule (Supports Bulk Rejection via plan_id)
app.put('/api/schedules/:id/reject', async (req, res) => {
  const { id } = req.params;
  const { staffId } = req.body;
  try {
    const { data, error } = await supabase
      .from('collection_schedules')
      .update({
        status: 'Rejected',
        approved_at: new Date().toISOString(),
        approved_by: staffId
      })
      .eq('id', id)
      .select();

    if (error) throw error;
    res.json(data);
  } catch (error) {
    res.status(500).json({ error: error.message });
  }
});

// Helper: Credit weekly saving into member_savings ledger & loans.total_saving when collection is Received
async function creditWeeklySavingsForSchedules(schedulesList, actorId) {
  if (!Array.isArray(schedulesList) || schedulesList.length === 0) return;

  try {
    const memberOrLoanIds = [...new Set(schedulesList.map(s => s.member_id).filter(Boolean))];
    if (memberOrLoanIds.length === 0) return;

    // Fetch matching loans to check saving_per_week & scheme_name
    const { data: loans } = await supabase
      .from('loans')
      .select('id, member_id, member_name, scheme_name, is_saving_plan, saving_per_week, total_saving')
      .or(`id.in.(${memberOrLoanIds.join(',')}),member_id.in.(${memberOrLoanIds.join(',')})`);

    const loanById = {};
    const loanByMemberId = {};
    (loans || []).forEach(l => {
      if (l.id) loanById[String(l.id)] = l;
      if (l.member_id) loanByMemberId[String(l.member_id)] = l;
    });

    const savingRows = [];
    const loanIncrementMap = {};

    for (const s of schedulesList) {
      const loan = loanById[String(s.member_id)] || loanByMemberId[String(s.member_id)];
      const isSavingLoan = Boolean(loan?.is_saving_plan) || String(loan?.scheme_name || s.plan_name || '').toLowerCase().includes('saving');
      const savingAmt = Number(s.saving_amount) || (isSavingLoan ? (Number(loan?.saving_per_week) || 100) : 0);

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
    const { data: schedules, error: schError } = await supabase
      .from('collection_schedules')
      .select('id, center_id, center_name, member_name, amount, collected_amount, status, scheduled_date')
      .eq('status', 'Paid');

    if (schError) throw schError;

    if (!schedules || schedules.length === 0) {
      return res.json([]);
    }

    // Fetch centers and staff to associate staff with schedules
    const [centersRes, staffRes] = await Promise.all([
      supabase.from('centers').select('id, staff_id'),
      supabase.from('staff').select('staff_id, name, branch')
    ]);

    const centers = centersRes.data || [];
    const staffList = staffRes.data || [];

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

    // Group by staff_id + scheduled_date
    const groupings = {};

    schedules.forEach(s => {
      const staffId = centerToStaffMap[s.center_id] || 'unassigned';
      const staffInfo = staffInfoMap[staffId] || { name: 'Unassigned Staff', branch: 'N/A' };
      const dateKey = s.scheduled_date;
      const groupKey = `${staffId}_${dateKey}`;

      if (!groupings[groupKey]) {
        groupings[groupKey] = {
          key: groupKey,
          staff_id: staffId,
          staff_name: staffInfo.name,
          branch: staffInfo.branch,
          scheduled_date: dateKey,
          total_collected: 0,
          collections_count: 0,
          centers: {}
        };
      }

      const amt = Number(s.collected_amount) || Number(s.amount) || 0;
      groupings[groupKey].total_collected += amt;
      groupings[groupKey].collections_count += 1;

      const cid = s.center_id;
      if (!groupings[groupKey].centers[cid]) {
        groupings[groupKey].centers[cid] = {
          center_id: cid,
          center_name: s.center_name || 'Unknown Center',
          collected: 0,
          members: []
        };
      }

      groupings[groupKey].centers[cid].collected += amt;
      groupings[groupKey].centers[cid].members.push({
        schedule_id: s.id,
        member_name: s.member_name,
        amount: Number(s.amount) || 0,
        collected_amount: amt,
        status: s.status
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



// Fetch members for a specific schedule's center (PD APPROVED ONLY)
app.get('/api/schedules/:id/members', async (req, res) => {
  const { id } = req.params;
  console.log(`\n--- DEBUG: Fetching members for schedule ${id} ---`);
  try {
    const { data: schedule, error: schError } = await supabase
      .from('collection_schedules')
      .select('center_id')
      .eq('id', id)
      .single();

    if (schError || !schedule) throw schError || new Error('Schedule not found');
    console.log(`DEBUG: Target Center ID: ${schedule.center_id}`);

    // 1. Fetch ALL PD verifications for this center to see what's happening
    const { data: allPDs, error: pdError } = await supabase
      .from('pd_verifications')
      .select('*')
      .eq('center_id', schedule.center_id);

    if (pdError) {
      console.error('PD fetch error:', pdError);
      throw pdError;
    }

    console.log(`DEBUG: Total PD records found for center ${schedule.center_id}: ${allPDs?.length || 0}`);
    if (allPDs && allPDs.length > 0) {
      console.log('DEBUG: PD Data Sample:', JSON.stringify(allPDs.slice(0, 2), null, 2));
    }

    // 2. Filter for approved ones (Case-insensitive)
    const approvedPDs = (allPDs || []).filter(pd => {
      const status = String(pd.status || '').toUpperCase();
      const verified = String(pd.pd_verified).toLowerCase();
      return status === 'APPROVED' || verified === 'true';
    });

    console.log(`DEBUG: Approved PD records count: ${approvedPDs.length}`);

    const approvedMemberIds = approvedPDs.map(pd => Number(pd.member_id)).filter(Boolean);

    if (approvedMemberIds.length === 0) {
      console.log('DEBUG: NO APPROVED MEMBERS FOUND in pd_verifications');
      return res.json([]);
    }

    // 3. Fetch members who are in the approved list
    const { data: members, error: memError } = await supabase
      .from('members')
      .select('id, name, member_no')
      .in('id', approvedMemberIds);

    if (memError) throw memError;
    console.log(`DEBUG: Success! Returning ${members.length} members`);

    res.json(members);
  } catch (error) {
    console.error('CRITICAL FETCH ERROR:', error);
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
    const schedules = await fetchAll(() => 
      supabase
        .from('collection_schedules')
        .select('center_id, amount')
        .neq('status', 'Received')
        .lte('scheduled_date', today)
    );

    // 4. Aggregate performance data
    const staffPerformance = staffList
      .filter(s => s.role && s.role.trim().toLowerCase() === 'relationship officer') // ROBUST FILTER: Only Relationship Officers
      .map(staff => {
        // Find IDs of centers managed by this specific staff member
        const managedCenterIds = centers
          .filter(c => c.staff_id === staff.staff_id)
          .map(c => c.id);

        // Calculate total scheduled collection amount for those centers
        const totalCollection = schedules
          .filter(s => managedCenterIds.includes(s.center_id))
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

// Staff Daily Performance: per-staff today's regular target/collected, OD recovered today, penalty, bill counts, and center breakdown
app.get('/api/staff-daily-performance', cacheMiddleware(10), async (req, res) => {
  try {
    const getIstDateStr = (d = new Date()) => new Date(d.getTime() + 330 * 60000).toISOString().split('T')[0];
    const date = req.query.date || getIstDateStr();
    const istStartIso = new Date(`${date}T00:00:00+05:30`).toISOString();
    const istEndIso = new Date(`${date}T23:59:59.999+05:30`).toISOString();

    // 1. Fetch all staff (RO only)
    const { data: staffList, error: staffError } = await supabase
      .from('staff')
      .select('staff_id, name, branch, role');
    if (staffError) throw staffError;

    // 2. Fetch all centers
    const { data: centers, error: centerError } = await supabase
      .from('centers')
      .select('id, name, staff_id');
    if (centerError) throw centerError;

    // Helper: query collection_schedules with column fallback for older schemas
    const fetchSchedulesWithFallback = async (applyFilter) => {
      const columnSets = [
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

    // 3. Fetch regular schedules for selected date & other-date (OD / Advance) schedules collected on selected IST date
    const [schedules, otherDateSchedules] = await Promise.all([
      fetchSchedulesWithFallback((q) => q.eq('scheduled_date', date)),
      fetchSchedulesWithFallback((q) =>
        q.neq('scheduled_date', date)
          .in('status', ['Paid', 'Received', 'Partial'])
          .gte('approved_at', istStartIso)
          .lte('approved_at', istEndIso)
      )
    ]);

    const allRelevantSchedules = [...schedules, ...otherDateSchedules];

    // 3b. Fetch loan amounts and member LN numbers (member_no)
    const toNumericIds = (vals) => [...new Set(vals.map(Number).filter(n => Number.isFinite(n) && n > 0))];
    const scheduleLoanIds = toNumericIds(allRelevantSchedules.map(s => s.loan_id));
    const scheduleMemberIds = toNumericIds(allRelevantSchedules.map(s => s.member_id));
    const scheduleCenterIds = toNumericIds(allRelevantSchedules.map(s => s.center_id));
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
        .select('id, member_id, member_name, center_id, amount_sanctioned')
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
        totalLoan: Number(matchedLoan?.amount_sanctioned) || 0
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
          regular_penalty: 0,
          regular_total_bills: 0,
          regular_paid_bills: 0,
          od_emi_collected: 0,
          od_penalty: 0,
          od_collected: 0,
          od_bills_count: 0,
          advance_collected: 0,
          advance_bills_count: 0,
          pending_receive_ids: [],
          centers: {},
          od_bills: [],
          advance_bills: []
        };
      });

    // 6a. Aggregate regular schedules for selected date (only count cash actually collected on selected IST date)
    schedules.forEach(s => {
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

      staffMap[sid].target += amt;
      staffMap[sid].collected += collAmt;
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
        emi_amount: Number(s.emi_amount) || amt,
        saving_amount: Number(s.saving_amount) || 0,
        total_loan: meta.totalLoan,
        collected: collAmt,
        paid_other_date: paidOnDifferentDate ? collectedIstDate : null,
        paid_other_type: paidOnDifferentDate ? (collectedIstDate > date ? 'late' : 'advance') : null,
        actual_collected_amount: paidOnDifferentDate ? rawPaidAmt : collAmt,
        status: s.status
      });
    });

    // 6b. Aggregate OD (< date) & Advance (> date) schedules collected on selected IST date
    const selectedDateMs = new Date(`${date}T00:00:00Z`).getTime();
    otherDateSchedules.forEach(s => {
      const centerInfo = centerToStaff[s.center_id];
      if (!centerInfo || !centerInfo.staff_id) return;
      const sid = centerInfo.staff_id;
      if (!staffMap[sid]) return;

      const amt = Number(s.amount) || 0;
      const collAmt = Number(s.collected_amount) || amt;
      const dueDateMs = s.scheduled_date ? new Date(`${s.scheduled_date}T00:00:00Z`).getTime() : selectedDateMs;
      const isAdvance = s.scheduled_date > date;
      const meta = resolveScheduleMeta(s);

      if (s.status === 'Paid' || s.status === 'Partial') {
        staffMap[sid].pending_receive_ids.push(s.id);
      }

      if (isAdvance) {
        const daysEarly = Math.max(1, Math.round((dueDateMs - selectedDateMs) / 86400000));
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
          collected: collAmt,
          total_loan: meta.totalLoan,
          days_early: daysEarly,
          status: s.status,
          collected_at: s.approved_at
        });
      } else {
        const penalty = Math.max(0, collAmt - amt);
        const emiCollected = Math.max(0, collAmt - penalty);
        const daysLate = Math.max(0, Math.round((selectedDateMs - dueDateMs) / 86400000));

        staffMap[sid].od_emi_collected += emiCollected;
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
          penalty,
          collected: collAmt,
          total_loan: meta.totalLoan,
          days_late: daysLate,
          status: s.status,
          collected_at: s.approved_at
        });
      }
    });

    // 7. Format result
    const result = Object.values(staffMap)
      .filter(s => s.target > 0 || s.od_collected > 0 || s.advance_collected > 0)
      .map(s => {
        const regularPrincipal = Math.max(0, s.collected - s.regular_penalty);
        const totalPenalty = s.regular_penalty + s.od_penalty;
        const totalCollected = s.collected + s.od_collected + s.advance_collected;
        const totalBillsEntered = s.regular_paid_bills + s.od_bills_count + s.advance_bills_count;
        return {
          staff_id: s.staff_id,
          staff_name: s.staff_name,
          branch: s.branch,
          target: s.target,
          collected: s.collected,
          regular_collected: regularPrincipal,
          regular_penalty: s.regular_penalty,
          od_emi_collected: s.od_emi_collected,
          od_penalty: s.od_penalty,
          od_collected: s.od_collected,
          advance_collected: s.advance_collected,
          advance_bills_count: s.advance_bills_count,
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

    const [staffRes, centersRes, schedulesRes, ledgerRes, membersRes] = await Promise.all([
      supabase.from('staff').select('staff_id, branch, name'),
      supabase.from('centers').select('id, name, staff_id'),
      supabase.from('collection_schedules').select('id, member_id, week_number, amount, status, scheduled_date').in('member_id', loanIds),
      supabase.from('member_savings').select('*').in('loan_id', loanIds).order('created_at', { ascending: false }),
      memberIds.length > 0 ? supabase.from('members').select('id, member_no').in('id', memberIds) : Promise.resolve({ data: [] })
    ]);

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
      const key = String(s.member_id);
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

      const receivedWeeks = schs.filter(s => s.status === 'Received').length;
      const savingPerWeek = Number(l.saving_per_week) || 100;
      const stpAmount = l.stp_amount !== undefined && l.stp_amount !== null ? Number(l.stp_amount) : 150;

      // Compute from ledger if available, else derive from Received weeks
      const ledgerStp = ledger.filter(e => e.transaction_type === 'STP').reduce((sum, e) => sum + (Number(e.amount) || 0), 0);
      const ledgerWeekly = ledger.filter(e => e.transaction_type === 'WEEKLY_SAVING').reduce((sum, e) => sum + (Number(e.amount) || 0), 0);
      const ledgerWithdrawn = ledger.filter(e => e.transaction_type === 'WITHDRAWAL').reduce((sum, e) => sum + (Number(e.amount) || 0), 0);

      const effectiveStp = ledgerStp > 0 ? ledgerStp : stpAmount;
      const effectiveWeeklySaving = ledgerWeekly > 0 ? ledgerWeekly : (receivedWeeks * savingPerWeek);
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
