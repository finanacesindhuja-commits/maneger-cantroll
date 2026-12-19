import React, { useState, useEffect, useMemo, useCallback } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  ShieldAlert, Search, RefreshCw, Menu, CheckCircle2, Clock,
  Calendar, AlertTriangle, X, Eye, Percent, Banknote, Ban,
  PiggyBank, UserCheck, Building2, FileText, ArrowRight
} from 'lucide-react';
import { API_URL } from '../config';
import Sidebar from '../components/Sidebar';
import {
  COLLECTION_API_URL,
  formatIstDateTime,
  formatWeekRanges,
  formatInr,
  toIstDateStr
} from '../utils/foreclosureHelpers';

export default function Foreclosures() {
  const navigate = useNavigate();
  const role = localStorage.getItem('role');
  const staffId = localStorage.getItem('staffId');
  const userName = localStorage.getItem('name');
  const branch = localStorage.getItem('branch');

  if (role !== 'Manager') {
    return (
      <div className="min-h-screen flex items-center justify-center bg-[#030303] text-white flex-col gap-4">
        <h2 className="text-2xl font-black text-red-500">Access Denied</h2>
        <p className="text-slate-400 text-sm">You do not have manager privileges to view this page.</p>
        <button onClick={() => navigate('/login')} className="px-6 py-2 bg-indigo-600 rounded-xl font-bold">
          Return to Login
        </button>
      </div>
    );
  }

  const [records, setRecords] = useState([]);
  const [sqlReady, setSqlReady] = useState(true);
  const [dataSource, setDataSource] = useState('');
  const [loading, setLoading] = useState(true);
  const [isSidebarOpen, setIsSidebarOpen] = useState(false);

  // Filters
  const [searchQuery, setSearchQuery] = useState('');
  const [statusFilter, setStatusFilter] = useState('ALL');
  const [dateFilter, setDateFilter] = useState('');

  // Modal & Verify state
  const [selectedRecord, setSelectedRecord] = useState(null);
  const [managerRemarks, setManagerRemarks] = useState('');
  const [verifyingLoanId, setVerifyingLoanId] = useState(null);
  const [toast, setToast] = useState(null);
  const [sidebarRefreshKey, setSidebarRefreshKey] = useState(0);

  const showToast = (msg, type = 'success') => {
    setToast({ msg, type });
    setTimeout(() => setToast(null), 4000);
  };

  const fetchForeclosures = useCallback(async (silent = false) => {
    if (!silent) setLoading(true);
    try {
      let res = await fetch(`${API_URL}/api/foreclosures`);
      if (!res.ok) {
        // Fallback directly to Collection Control backend if Manager Control backend doesn't have the route yet
        res = await fetch(`${COLLECTION_API_URL}/api/foreclosures`);
      }
      const data = await res.json();
      if (res.ok) {
        const list = Array.isArray(data) ? data : (data.records || []);
        setRecords(list);
        setSqlReady(data.sqlReady !== false);
        setDataSource(data.source || '');
      }
    } catch (err) {
      console.error('Foreclosures fetch error:', err);
      try {
        const fbRes = await fetch(`${COLLECTION_API_URL}/api/foreclosures`);
        const fbData = await fbRes.json();
        if (fbRes.ok) {
          setRecords(Array.isArray(fbData) ? fbData : (fbData.records || []));
          setDataSource('collection_api');
        }
      } catch (fbErr) {
        console.error('Collection Control fallback error:', fbErr);
      }
    } finally {
      if (!silent) setLoading(false);
    }
  }, []);

  useEffect(() => {
    fetchForeclosures();
    const interval = setInterval(() => fetchForeclosures(true), 15000);
    return () => clearInterval(interval);
  }, [fetchForeclosures]);

  const statusCounts = useMemo(() => {
    const all = records.length;
    const pending = records.filter(r => r.manager_status !== 'VERIFIED').length;
    const verified = records.filter(r => r.manager_status === 'VERIFIED').length;
    return { all, pending, verified };
  }, [records]);

  const filteredRecords = useMemo(() => {
    const q = searchQuery.trim().toLowerCase();
    const cleanQ = q.replace(/[^a-z0-9]/g, '');

    return records.filter(r => {
      if (statusFilter === 'PENDING_VERIFICATION' && r.manager_status === 'VERIFIED') return false;
      if (statusFilter === 'VERIFIED' && r.manager_status !== 'VERIFIED') return false;

      if (dateFilter) {
        const istDate = r.foreclosed_date_ist || toIstDateStr(r.foreclosed_at || r.created_at);
        if (istDate !== dateFilter) return false;
      }

      if (!q) return true;
      const memberName = (r.member_name || '').toLowerCase();
      const memberNo = (r.member_no || '').toLowerCase();
      const cleanMemberNo = memberNo.replace(/[^a-z0-9]/g, '');
      const centerName = (r.center_name || '').toLowerCase();
      const loanIdStr = String(r.loan_id || '');
      const staffStr = `${r.foreclosed_by_name || ''} ${r.foreclosed_by_staff_id || ''}`.toLowerCase();

      return (
        memberName.includes(q) ||
        memberNo.includes(q) ||
        (cleanQ && cleanMemberNo.includes(cleanQ)) ||
        centerName.includes(q) ||
        loanIdStr.includes(q) ||
        staffStr.includes(q)
      );
    });
  }, [records, searchQuery, statusFilter, dateFilter]);

  const kpiSummary = useMemo(() => {
    const totalCount = filteredRecords.length;
    const pendingCount = filteredRecords.filter(r => r.manager_status !== 'VERIFIED').length;
    const verifiedCount = filteredRecords.filter(r => r.manager_status === 'VERIFIED').length;
    const totalEmiGross = filteredRecords.reduce((s, r) => s + (Number(r.remaining_emi_gross) || 0), 0);
    const totalExcludedSaving = filteredRecords.reduce((s, r) => s + (Number(r.excluded_saving_amount) || 0), 0);
    const totalLatePenalty = filteredRecords.reduce((s, r) => s + (Number(r.late_penalty_amount) || 0), 0);
    const totalWaiverAmount = filteredRecords.reduce((s, r) => s + (Number(r.waiver_amount) || 0), 0);
    const totalNetCollected = filteredRecords.reduce((s, r) => s + (Number(r.net_settlement_paid) || 0), 0);
    const totalExistingSaving = filteredRecords.reduce((s, r) => s + (Number(r.existing_saving_balance) || 0), 0);
    const avgWaiverPct = totalCount > 0
      ? Number((filteredRecords.reduce((s, r) => s + (Number(r.waiver_percentage) || 0), 0) / totalCount).toFixed(1))
      : 0;

    return {
      totalCount,
      pendingCount,
      verifiedCount,
      totalEmiGross,
      totalExcludedSaving,
      totalLatePenalty,
      totalWaiverAmount,
      totalNetCollected,
      totalExistingSaving,
      avgWaiverPct
    };
  }, [filteredRecords]);

  const openDetailModal = (rec) => {
    setSelectedRecord(rec);
    setManagerRemarks(rec.manager_remarks || '');
  };

  const handleVerifyForeclosure = async (rec, remarksOverride) => {
    const loanId = rec.loan_id;
    if (!loanId) return;
    setVerifyingLoanId(loanId);
    const payload = {
      verifiedBy: staffId || 'Manager',
      verifiedByName: userName || staffId || 'Manager',
      managerRemarks: (remarksOverride !== undefined ? remarksOverride : managerRemarks).trim() || null
    };

    try {
      let res = await fetch(`${API_URL}/api/foreclosures/${loanId}/verify`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload)
      });

      if (res.status === 404) {
        res = await fetch(`${COLLECTION_API_URL}/api/foreclosures/${loanId}/verify`, {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify(payload)
        });
      }

      const data = await res.json();
      if (res.ok) {
        showToast(`Force closure verified for ${rec.member_name} (${formatInr(rec.net_settlement_paid)})!`, 'success');
        setSelectedRecord(null);
        setManagerRemarks('');
        await fetchForeclosures(true);
        setSidebarRefreshKey(k => k + 1);
      } else {
        showToast(data.error || 'Verification failed. Please retry.', 'error');
      }
    } catch (err) {
      console.error('Foreclosure verify error:', err);
      showToast('Server error while verifying force closure.', 'error');
    } finally {
      setVerifyingLoanId(null);
    }
  };

  return (
    <div className="min-h-screen bg-[#030303] text-slate-100 flex font-sans selection:bg-amber-500/30 relative overflow-hidden">
      {/* Ambient Background */}
      <div className="fixed inset-0 pointer-events-none overflow-hidden z-0">
        <div className="absolute top-[-10%] left-[-15%] w-[55%] h-[50%] rounded-full bg-amber-500/5 blur-[130px]" />
        <div className="absolute bottom-[-10%] right-[-15%] w-[55%] h-[50%] rounded-full bg-rose-500/5 blur-[130px]" />
        <div className="absolute top-[40%] left-[35%] w-[35%] h-[35%] rounded-full bg-indigo-500/4 blur-[110px]" />
      </div>

      {isSidebarOpen && (
        <div
          className="fixed inset-0 bg-black/80 backdrop-blur-md z-[60] lg:hidden"
          onClick={() => setIsSidebarOpen(false)}
        />
      )}

      <Sidebar isSidebarOpen={isSidebarOpen} setIsSidebarOpen={setIsSidebarOpen} refreshKey={sidebarRefreshKey} />

      {/* Toast */}
      {toast && (
        <div className={`fixed top-6 right-6 z-[100] flex items-center gap-3 px-5 py-4 rounded-2xl shadow-2xl border backdrop-blur-xl text-sm font-bold ${
          toast.type === 'success'
            ? 'bg-emerald-500/15 border-emerald-500/30 text-emerald-300'
            : 'bg-rose-500/15 border-rose-500/30 text-rose-300'
        }`}>
          {toast.type === 'success' ? <CheckCircle2 className="w-5 h-5 text-emerald-400 shrink-0" /> : <AlertTriangle className="w-5 h-5 text-rose-400 shrink-0" />}
          <span>{toast.msg}</span>
        </div>
      )}

      <main className="flex-1 lg:ml-72 p-4 md:p-8 min-w-0 z-10 relative">
        {/* Header */}
        <header className="flex justify-between items-center mb-8 bg-[#09090e]/40 p-4 md:p-6 rounded-3xl border border-white/[0.05] backdrop-blur-xl shadow-2xl">
          <div className="flex items-center gap-3 md:gap-4">
            <button
              onClick={() => setIsSidebarOpen(true)}
              className="lg:hidden w-10 h-10 bg-white/5 rounded-xl flex items-center justify-center text-slate-400 border border-white/5 mr-1 hover:text-white transition-all"
            >
              <Menu size={20} />
            </button>
            <div className="w-12 h-12 md:w-14 md:h-14 bg-gradient-to-br from-amber-500 to-rose-600 rounded-2xl flex items-center justify-center shadow-lg shadow-amber-500/20 border border-white/10 shrink-0">
              <ShieldAlert className="text-white w-6 h-6 md:w-7 md:h-7" />
            </div>
            <div>
              <p className="text-[10px] text-amber-400 font-extrabold uppercase tracking-widest mb-0.5">
                {staffId} • {branch || 'General Branch'}
              </p>
              <h1 className="text-lg md:text-2xl font-black text-white tracking-tight">Force Closures &amp; Waiver Audit</h1>
            </div>
          </div>

          <div className="flex items-center gap-3">
            <span className="hidden sm:flex items-center gap-1.5 text-[10px] text-amber-300 font-extrabold uppercase tracking-widest bg-amber-500/10 border border-amber-500/20 px-3 py-2 rounded-xl">
              EMI Only • Future Savings Excluded
            </span>
            <button
              onClick={() => fetchForeclosures()}
              className="p-3 bg-white/5 rounded-xl border border-white/5 text-slate-400 hover:text-amber-400 hover:bg-white/10 active:scale-95 transition-all"
              title="Refresh Foreclosures"
            >
              <RefreshCw size={16} />
            </button>
          </div>
        </header>

        {/* Fallback SQL Notice (when table not yet created in Supabase) */}
        {!sqlReady && (
          <div className="mb-6 p-4 bg-amber-500/10 border border-amber-500/30 rounded-2xl flex items-center justify-between gap-3 flex-wrap">
            <div className="flex items-center gap-3">
              <AlertTriangle className="text-amber-400 shrink-0" size={20} />
              <p className="text-xs font-bold text-amber-200">
                Table <code className="bg-black/40 px-1.5 py-0.5 rounded">public.loan_foreclosures</code> is not created yet — reading safely via{' '}
                <span className="text-amber-400 uppercase">{dataSource === 'collection_api' ? 'Collection Control API' : 'Supabase Storage Fallback'}</span>.
                Run <code className="bg-black/40 px-1.5 py-0.5 rounded">create_loan_foreclosures.sql</code> in Supabase SQL Editor to enable direct table sync.
              </p>
            </div>
          </div>
        )}

        {/* 5 KPI Cards */}
        <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-5 gap-4 mb-8">
          {/* 1. Total Force Closures & Pending Verification */}
          <div className="bg-[#09090e]/60 border border-white/10 backdrop-blur-xl p-5 rounded-3xl relative overflow-hidden">
            <div className="flex items-center justify-between mb-3">
              <div className="p-2.5 bg-indigo-500/10 rounded-xl border border-indigo-500/20">
                <ShieldAlert className="w-4 h-4 text-indigo-400" />
              </div>
              {kpiSummary.pendingCount > 0 ? (
                <span className="text-[9px] font-black uppercase px-2 py-0.5 rounded-full bg-amber-500/20 text-amber-300 border border-amber-500/30 animate-pulse">
                  {kpiSummary.pendingCount} Pending
                </span>
              ) : (
                <span className="text-[9px] font-black uppercase px-2 py-0.5 rounded-full bg-emerald-500/15 text-emerald-300 border border-emerald-500/25">
                  All Verified
                </span>
              )}
            </div>
            <p className="text-[10px] font-extrabold text-slate-500 uppercase tracking-widest mb-1">Total Force Closures</p>
            <h3 className="text-2xl font-black text-white">{kpiSummary.totalCount}</h3>
            <p className="text-[9px] font-bold text-slate-400 uppercase mt-1.5">
              {kpiSummary.pendingCount} Pending • {kpiSummary.verifiedCount} Verified
            </p>
          </div>

          {/* 2. Total EMI Gross Due */}
          <div className="bg-[#09090e]/60 border border-sky-500/20 backdrop-blur-xl p-5 rounded-3xl relative overflow-hidden">
            <div className="p-2.5 bg-sky-500/10 rounded-xl border border-sky-500/20 w-fit mb-3">
              <Banknote className="w-4 h-4 text-sky-400" />
            </div>
            <p className="text-[10px] font-extrabold text-slate-500 uppercase tracking-widest mb-1">Total EMI Gross Due</p>
            <h3 className="text-2xl font-black text-sky-400">{formatInr(kpiSummary.totalEmiGross)}</h3>
            <p className="text-[9px] font-bold text-slate-400 uppercase mt-1.5">
              {kpiSummary.totalLatePenalty > 0
                ? `+ ${formatInr(kpiSummary.totalLatePenalty)} Late Penalty`
                : 'Remaining EMI Principal + Int'}
            </p>
          </div>

          {/* 3. Total Future Savings Excluded */}
          <div className="bg-[#09090e]/60 border border-slate-500/25 backdrop-blur-xl p-5 rounded-3xl relative overflow-hidden">
            <div className="flex items-center justify-between mb-3">
              <div className="p-2.5 bg-slate-500/10 rounded-xl border border-slate-500/25">
                <Ban className="w-4 h-4 text-slate-300" />
              </div>
              <span className="text-[8px] font-black uppercase px-2 py-0.5 rounded-full bg-slate-500/20 text-slate-300 border border-slate-500/30">
                Not Charged
              </span>
            </div>
            <p className="text-[10px] font-extrabold text-slate-500 uppercase tracking-widest mb-1">Future Savings Excluded</p>
            <h3 className="text-2xl font-black text-slate-200">{formatInr(kpiSummary.totalExcludedSaving)}</h3>
            <p className="text-[9px] font-bold text-emerald-400/80 uppercase mt-1.5">
              Excluded • Not Credited
            </p>
          </div>

          {/* 4. Total Waiver Given */}
          <div className="bg-[#09090e]/60 border border-amber-500/25 backdrop-blur-xl p-5 rounded-3xl relative overflow-hidden">
            <div className="flex items-center justify-between mb-3">
              <div className="p-2.5 bg-amber-500/10 rounded-xl border border-amber-500/20">
                <Percent className="w-4 h-4 text-amber-400" />
              </div>
              <span className="text-[9px] font-black uppercase px-2 py-0.5 rounded-full bg-amber-500/20 text-amber-300 border border-amber-500/30">
                Avg {kpiSummary.avgWaiverPct}%
              </span>
            </div>
            <p className="text-[10px] font-extrabold text-slate-500 uppercase tracking-widest mb-1">Total Waiver Given</p>
            <h3 className="text-2xl font-black text-amber-400">{formatInr(kpiSummary.totalWaiverAmount)}</h3>
            <p className="text-[9px] font-bold text-amber-400/75 uppercase mt-1.5">
              Avg Waiver {kpiSummary.avgWaiverPct}% Applied
            </p>
          </div>

          {/* 5. Total Net Cash Collected */}
          <div className="bg-gradient-to-br from-emerald-600/80 to-teal-700/80 border border-emerald-400/30 p-5 rounded-3xl shadow-xl shadow-emerald-500/15 relative overflow-hidden">
            <div className="flex items-center justify-between mb-3">
              <div className="p-2.5 bg-white/15 rounded-xl border border-white/20">
                <CheckCircle2 className="w-4 h-4 text-white" />
              </div>
              <span className="text-[8px] font-black uppercase px-2 py-0.5 rounded-full bg-black/25 text-white border border-white/15">
                EMI Only
              </span>
            </div>
            <p className="text-[10px] font-extrabold text-white/80 uppercase tracking-widest mb-1">Net Cash Collected</p>
            <h3 className="text-2xl font-black text-white">{formatInr(kpiSummary.totalNetCollected)}</h3>
            <p className="text-[9px] font-bold text-white/75 uppercase mt-1.5">
              Passbook Bal: {formatInr(kpiSummary.totalExistingSaving)}
            </p>
          </div>
        </div>

        {/* Filters & Search */}
        <div className="bg-[#09090e]/50 border border-white/[0.05] backdrop-blur-xl rounded-3xl p-5 mb-8 flex flex-col lg:flex-row gap-4 justify-between items-stretch lg:items-center shadow-xl">
          {/* Search */}
          <div className="relative flex-1 max-w-md">
            <Search className="absolute left-3.5 top-1/2 -translate-y-1/2 text-amber-400 w-4 h-4" />
            <input
              type="text"
              placeholder="Search Member, LN-591967, Center (KVL-C2), Loan ID..."
              value={searchQuery}
              onChange={(e) => setSearchQuery(e.target.value)}
              className="w-full pl-10 pr-10 py-2.5 bg-white/5 border border-white/10 hover:border-amber-500/30 rounded-2xl text-slate-200 text-xs font-bold focus:outline-none focus:border-amber-500/60 transition-all"
            />
            {searchQuery && (
              <button
                onClick={() => setSearchQuery('')}
                className="absolute right-3 top-1/2 -translate-y-1/2 text-slate-400 hover:text-white p-1"
                title="Clear search"
              >
                <X className="w-3.5 h-3.5" />
              </button>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-3">
            {/* Status Filter Pills */}
            <div className="flex items-center gap-1.5 bg-white/5 border border-white/10 rounded-2xl p-1">
              {[
                { key: 'ALL', label: `All (${statusCounts.all})` },
                { key: 'PENDING_VERIFICATION', label: `Pending (${statusCounts.pending})` },
                { key: 'VERIFIED', label: `Verified (${statusCounts.verified})` }
              ].map(tab => (
                <button
                  key={tab.key}
                  onClick={() => setStatusFilter(tab.key)}
                  className={`px-3 py-1.5 rounded-xl text-[10px] font-black uppercase tracking-wider transition-all ${
                    statusFilter === tab.key
                      ? tab.key === 'PENDING_VERIFICATION'
                        ? 'bg-amber-500 text-slate-950 shadow-lg'
                        : tab.key === 'VERIFIED'
                        ? 'bg-emerald-500 text-slate-950 shadow-lg'
                        : 'bg-indigo-500 text-white shadow-lg'
                      : 'text-slate-400 hover:text-white'
                  }`}
                >
                  {tab.label}
                </button>
              ))}
            </div>

            {/* IST Date Filter */}
            <div className="flex items-center gap-2 bg-white/5 border border-white/10 rounded-2xl px-3 py-1.5">
              <Calendar className="text-amber-400 w-3.5 h-3.5" />
              <span className="text-[10px] font-bold text-slate-400 uppercase">IST Date:</span>
              <input
                type="date"
                value={dateFilter}
                onChange={(e) => setDateFilter(e.target.value)}
                className="bg-transparent border-none text-xs font-bold text-slate-200 focus:ring-0 cursor-pointer p-0 font-mono"
              />
              {dateFilter && (
                <button
                  onClick={() => setDateFilter('')}
                  className="text-slate-400 hover:text-white p-0.5"
                  title="Clear date filter"
                >
                  <X className="w-3.5 h-3.5" />
                </button>
              )}
            </div>
          </div>
        </div>

        {/* Detailed Foreclosures Table */}
        <div className="bg-[#09090e]/50 border border-white/[0.05] backdrop-blur-xl rounded-3xl overflow-hidden shadow-2xl">
          <div className="overflow-x-auto">
            <table className="w-full text-left border-collapse min-w-[1050px]">
              <thead>
                <tr className="bg-white/[0.02] border-b border-white/[0.05] text-slate-400 text-[10px] uppercase font-extrabold tracking-widest">
                  <th className="px-5 py-4">Member &amp; Loan Info</th>
                  <th className="px-5 py-4">Weeks Covered</th>
                  <th className="px-5 py-4">EMI vs Savings Excluded</th>
                  <th className="px-5 py-4">Waiver %</th>
                  <th className="px-5 py-4">Net Collected &amp; Passbook</th>
                  <th className="px-5 py-4">Foreclosed By &amp; Status</th>
                  <th className="px-5 py-4 text-right">Actions</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-white/[0.04] text-xs">
                {loading ? (
                  <tr>
                    <td colSpan="7" className="px-6 py-20 text-center text-slate-500 font-bold">
                      <div className="flex flex-col items-center gap-3">
                        <RefreshCw className="animate-spin text-amber-500 w-8 h-8" />
                        <span>Loading force closure records...</span>
                      </div>
                    </td>
                  </tr>
                ) : filteredRecords.length === 0 ? (
                  <tr>
                    <td colSpan="7" className="px-6 py-20 text-center text-slate-500 font-bold">
                      <div className="flex flex-col items-center gap-2">
                        <ShieldAlert className="w-8 h-8 text-slate-600 mb-1" />
                        <span className="uppercase text-[10px] tracking-wider">No force closures match your filters.</span>
                      </div>
                    </td>
                  </tr>
                ) : filteredRecords.map((rec) => {
                  const isVerified = rec.manager_status === 'VERIFIED';
                  const hasWaiver = (Number(rec.waiver_percentage) || 0) > 0;
                  const weekRange = formatWeekRanges(rec.foreclosed_week_numbers);
                  const isBusy = verifyingLoanId === rec.loan_id;

                  return (
                    <tr
                      key={rec.loan_id}
                      onClick={() => openDetailModal(rec)}
                      className="hover:bg-white/[0.025] transition-all cursor-pointer group"
                    >
                      {/* Member & Loan Info */}
                      <td className="px-5 py-4 align-top">
                        <div className="flex items-center gap-2 flex-wrap">
                          <span className="font-black text-white text-sm uppercase group-hover:text-amber-300 transition-colors">
                            {rec.member_name}
                          </span>
                          <span className="text-[10px] font-mono font-black text-amber-400 bg-amber-500/10 border border-amber-500/20 px-2 py-0.5 rounded">
                            {rec.member_no || `LN-${rec.member_id || rec.loan_id}`}
                          </span>
                        </div>
                        <div className="flex items-center gap-2 mt-1.5 flex-wrap">
                          <span className="text-[10px] font-bold text-indigo-300 bg-indigo-500/10 border border-indigo-500/20 px-2 py-0.5 rounded uppercase">
                            {rec.center_name}
                          </span>
                          <span className="text-[10px] font-bold text-slate-400">
                            Loan #{rec.loan_id} • {formatInr(rec.amount_sanctioned)}
                          </span>
                        </div>
                        <div className="flex items-center gap-1.5 mt-1.5 flex-wrap">
                          {rec.scheme_name && (
                            <span className="text-[9px] font-bold text-slate-300 bg-white/5 border border-white/10 px-2 py-0.5 rounded">
                              {rec.scheme_name}
                            </span>
                          )}
                          {rec.is_saving_plan && (
                            <span className="text-[9px] font-black text-emerald-300 bg-emerald-500/10 border border-emerald-500/20 px-2 py-0.5 rounded uppercase">
                              Saving Plan
                            </span>
                          )}
                        </div>
                      </td>

                      {/* Weeks Covered */}
                      <td className="px-5 py-4 align-top">
                        <div className="font-black text-white text-xs">
                          {rec.foreclosed_weeks_count} Weeks: <span className="text-amber-300 font-mono">{weekRange}</span>
                        </div>
                        <div className="text-[10px] text-slate-400 font-bold mt-1">
                          Total {rec.total_weeks} Wks • {rec.paid_weeks_before} Paid Before
                        </div>
                      </td>

                      {/* EMI vs Savings Excluded */}
                      <td className="px-5 py-4 align-top space-y-1">
                        <div className="text-xs font-bold text-slate-200">
                          EMI Due: <span className="font-black text-sky-400">{formatInr(rec.remaining_emi_gross)}</span>
                        </div>
                        {Number(rec.excluded_saving_amount) > 0 ? (
                          <div className="inline-flex items-center gap-1 text-[9px] font-black text-slate-300 bg-slate-500/15 border border-slate-500/30 px-2 py-0.5 rounded-md">
                            <Ban className="w-2.5 h-2.5 text-slate-300 shrink-0" />
                            <span>{formatInr(rec.excluded_saving_amount)} Savings Excluded - Not Collected</span>
                          </div>
                        ) : (
                          <div className="text-[9px] text-slate-500 font-bold">No future savings</div>
                        )}
                        {Number(rec.late_penalty_amount) > 0 && (
                          <div className="text-[10px] font-bold text-rose-400">
                            + Late Penalty: {formatInr(rec.late_penalty_amount)}
                          </div>
                        )}
                      </td>

                      {/* Waiver % Badge */}
                      <td className="px-5 py-4 align-top">
                        {hasWaiver ? (
                          <div className="inline-flex flex-col gap-0.5 px-2.5 py-1.5 rounded-xl bg-gradient-to-r from-amber-500/20 to-rose-500/20 border border-amber-500/40">
                            <span className="text-[11px] font-black text-amber-300">
                              {rec.waiver_percentage}% Waiver
                            </span>
                            <span className="text-[10px] font-bold text-rose-300">
                              (-{formatInr(rec.waiver_amount)})
                            </span>
                          </div>
                        ) : (
                          <span className="inline-block px-2.5 py-1 rounded-xl bg-white/5 border border-white/10 text-[10px] font-black text-slate-400">
                            0% Waiver
                          </span>
                        )}
                      </td>

                      {/* Net Collected & Existing Passbook */}
                      <td className="px-5 py-4 align-top space-y-1">
                        <div className="flex items-center gap-2">
                          <span className="text-sm font-black text-emerald-400">{formatInr(rec.net_settlement_paid)}</span>
                          <span className="text-[9px] font-black uppercase px-1.5 py-0.5 rounded bg-emerald-500/10 border border-emerald-500/20 text-emerald-300">
                            {rec.payment_mode || 'Cash'}
                          </span>
                        </div>
                        <div className="flex items-center gap-1 text-[10px] font-bold text-teal-300">
                          <PiggyBank className="w-3 h-3 text-teal-400 shrink-0" />
                          <span>Passbook: {formatInr(rec.existing_saving_balance)}</span>
                        </div>
                        <p className="text-[9px] text-slate-500 font-semibold">Refundable in Savings</p>
                      </td>

                      {/* Audit & Status */}
                      <td className="px-5 py-4 align-top space-y-1.5">
                        <div>
                          <p className="text-[11px] font-bold text-slate-200 uppercase">
                            {rec.foreclosed_by_name || rec.foreclosed_by_staff_id || 'RO Staff'}
                          </p>
                          <p className="text-[9px] text-slate-400 font-semibold">
                            {rec.foreclosed_by_staff_id} • {formatIstDateTime(rec.foreclosed_at)}
                          </p>
                        </div>
                        <div>
                          {isVerified ? (
                            <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[9px] font-black uppercase bg-emerald-500/15 text-emerald-300 border border-emerald-500/30">
                              <CheckCircle2 className="w-3 h-3" /> VERIFIED
                            </span>
                          ) : (
                            <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[9px] font-black uppercase bg-amber-500/20 text-amber-300 border border-amber-500/40 animate-pulse">
                              <Clock className="w-3 h-3" /> PENDING_VERIFICATION
                            </span>
                          )}
                        </div>
                      </td>

                      {/* Actions */}
                      <td className="px-5 py-4 align-top text-right whitespace-nowrap" onClick={(e) => e.stopPropagation()}>
                        <div className="flex flex-col items-end gap-2">
                          {!isVerified && (
                            <button
                              disabled={isBusy}
                              onClick={() => openDetailModal(rec)}
                              className="px-3.5 py-2 bg-gradient-to-r from-emerald-500 to-teal-500 hover:from-emerald-400 hover:to-teal-400 disabled:opacity-50 text-slate-950 font-black text-[10px] uppercase tracking-wider rounded-xl shadow-lg shadow-emerald-500/20 flex items-center gap-1.5 transition-all"
                            >
                              <CheckCircle2 className="w-3.5 h-3.5" />
                              {isBusy ? 'Verifying...' : 'Verify & Approve'}
                            </button>
                          )}
                          <button
                            onClick={() => openDetailModal(rec)}
                            className="px-3 py-1.5 bg-white/5 hover:bg-white/10 border border-white/10 text-slate-300 hover:text-white font-bold text-[10px] uppercase tracking-wider rounded-xl flex items-center gap-1.5 transition-all"
                          >
                            <Eye className="w-3 h-3" /> Details
                          </button>
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </div>
      </main>

      {/* Detail & Verify Modal */}
      {selectedRecord && (
        <div className="fixed inset-0 z-[110] bg-black/80 backdrop-blur-md flex items-center justify-center p-4 overflow-y-auto">
          <div className="bg-[#0c0c14] border border-white/10 rounded-3xl max-w-2xl w-full p-6 md:p-8 shadow-2xl space-y-6 my-8">
            {/* Modal Header */}
            <div className="flex items-start justify-between gap-4 border-b border-white/10 pb-4">
              <div>
                <div className="flex items-center gap-2 flex-wrap mb-1">
                  <span className="text-[10px] font-black text-amber-400 uppercase tracking-widest">
                    Force Closure Audit
                  </span>
                  {selectedRecord.manager_status === 'VERIFIED' ? (
                    <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[9px] font-black uppercase bg-emerald-500/15 text-emerald-300 border border-emerald-500/30">
                      <CheckCircle2 className="w-3 h-3" /> VERIFIED
                    </span>
                  ) : (
                    <span className="inline-flex items-center gap-1 px-2.5 py-0.5 rounded-full text-[9px] font-black uppercase bg-amber-500/20 text-amber-300 border border-amber-500/40">
                      <Clock className="w-3 h-3" /> PENDING_VERIFICATION
                    </span>
                  )}
                </div>
                <h2 className="text-xl font-black text-white uppercase tracking-tight">
                  {selectedRecord.member_name}
                </h2>
                <div className="flex items-center gap-2 mt-1.5 flex-wrap">
                  <span className="text-[10px] font-mono font-black text-amber-400 bg-amber-500/10 border border-amber-500/20 px-2 py-0.5 rounded">
                    {selectedRecord.member_no || `LN-${selectedRecord.member_id || selectedRecord.loan_id}`}
                  </span>
                  <span className="text-[10px] font-bold text-indigo-300 bg-indigo-500/10 border border-indigo-500/20 px-2 py-0.5 rounded uppercase">
                    {selectedRecord.center_name}
                  </span>
                  <span className="text-[10px] font-bold text-slate-400">
                    Loan #{selectedRecord.loan_id} • Sanctioned {formatInr(selectedRecord.amount_sanctioned)}
                  </span>
                  {selectedRecord.is_saving_plan && (
                    <span className="text-[9px] font-black text-emerald-300 bg-emerald-500/10 border border-emerald-500/20 px-2 py-0.5 rounded uppercase">
                      Saving Plan
                    </span>
                  )}
                </div>
              </div>
              <button
                onClick={() => setSelectedRecord(null)}
                className="p-2 bg-white/5 hover:bg-white/10 rounded-xl text-slate-400 hover:text-white transition-all"
              >
                <X className="w-4 h-4" />
              </button>
            </div>

            {/* Weeks Covered */}
            <div className="bg-white/[0.03] border border-white/10 rounded-2xl p-4 space-y-2.5">
              <div className="flex items-center justify-between flex-wrap gap-2">
                <span className="text-[10px] font-black text-slate-400 uppercase tracking-widest">
                  Weeks Covered ({selectedRecord.scheme_name || 'Loan Schedule'})
                </span>
                <span className="text-xs font-black text-amber-300">
                  {selectedRecord.foreclosed_weeks_count} Foreclosed ({formatWeekRanges(selectedRecord.foreclosed_week_numbers)})
                </span>
              </div>
              <div className="grid grid-cols-3 gap-3 text-center">
                <div className="bg-black/30 rounded-xl p-2.5 border border-white/5">
                  <p className="text-[9px] text-slate-500 font-bold uppercase">Total Weeks</p>
                  <p className="text-sm font-black text-white">{selectedRecord.total_weeks}</p>
                </div>
                <div className="bg-black/30 rounded-xl p-2.5 border border-white/5">
                  <p className="text-[9px] text-slate-500 font-bold uppercase">Paid Before</p>
                  <p className="text-sm font-black text-emerald-400">{selectedRecord.paid_weeks_before}</p>
                </div>
                <div className="bg-black/30 rounded-xl p-2.5 border border-white/5">
                  <p className="text-[9px] text-slate-500 font-bold uppercase">Foreclosed Weeks</p>
                  <p className="text-sm font-black text-amber-400">{selectedRecord.foreclosed_weeks_count}</p>
                </div>
              </div>
              {Array.isArray(selectedRecord.foreclosed_week_numbers) && selectedRecord.foreclosed_week_numbers.length > 0 && (
                <div className="flex flex-wrap gap-1.5 pt-1">
                  {selectedRecord.foreclosed_week_numbers.map(w => (
                    <span key={w} className="text-[10px] font-mono font-black px-2 py-0.5 rounded bg-amber-500/10 border border-amber-500/20 text-amber-300">
                      W{w}
                    </span>
                  ))}
                </div>
              )}
            </div>

            {/* Amount Breakdown Waterfall */}
            <div className="bg-white/[0.03] border border-white/10 rounded-2xl p-4 space-y-2.5 text-xs">
              <p className="text-[10px] font-black text-slate-400 uppercase tracking-widest mb-2">
                Settlement Breakdown (EMI-Only • No Future Savings)
              </p>

              <div className="flex justify-between items-center py-1 border-b border-white/5">
                <span className="text-slate-300 font-bold">Remaining EMI Gross Due</span>
                <span className="font-black text-sky-400">{formatInr(selectedRecord.remaining_emi_gross)}</span>
              </div>

              <div className="flex justify-between items-center py-1 border-b border-white/5">
                <div className="flex items-center gap-2 flex-wrap">
                  <span className="text-slate-300 font-bold">Excluded Future Savings</span>
                  <span className="text-[9px] font-black px-2 py-0.5 rounded bg-slate-500/20 border border-slate-500/30 text-slate-300 uppercase">
                    Savings Excluded - Not Collected
                  </span>
                </div>
                <span className="font-black text-slate-400 line-through">{formatInr(selectedRecord.excluded_saving_amount)}</span>
              </div>

              <div className="flex justify-between items-center py-1 border-b border-white/5">
                <span className="text-slate-300 font-bold">Late Penalty</span>
                <span className={`font-black ${Number(selectedRecord.late_penalty_amount) > 0 ? 'text-rose-400' : 'text-slate-400'}`}>
                  {formatInr(selectedRecord.late_penalty_amount)}
                </span>
              </div>

              <div className="flex justify-between items-center py-1 border-b border-white/5">
                <div className="flex items-center gap-2">
                  <span className="text-slate-300 font-bold">Waiver Applied</span>
                  <span className={`text-[10px] font-black px-2 py-0.5 rounded border ${
                    Number(selectedRecord.waiver_percentage) > 0
                      ? 'bg-amber-500/20 text-amber-300 border-amber-500/40'
                      : 'bg-white/5 text-slate-400 border-white/10'
                  }`}>
                    {selectedRecord.waiver_percentage || 0}% Waiver
                  </span>
                </div>
                <span className="font-black text-rose-400">
                  {Number(selectedRecord.waiver_amount) > 0 ? `-${formatInr(selectedRecord.waiver_amount)}` : '₹0'}
                </span>
              </div>

              <div className="flex justify-between items-center pt-2">
                <div>
                  <span className="text-sm font-black text-white uppercase">Net Settlement Collected</span>
                  <span className="ml-2 text-[10px] font-black uppercase px-2 py-0.5 rounded bg-emerald-500/15 border border-emerald-500/30 text-emerald-300">
                    {selectedRecord.payment_mode || 'Cash'}
                  </span>
                </div>
                <span className="text-xl font-black text-emerald-400">{formatInr(selectedRecord.net_settlement_paid)}</span>
              </div>
            </div>

            {/* Existing Saving Passbook Balance */}
            <div className="bg-teal-500/10 border border-teal-500/25 rounded-2xl p-4 flex items-center justify-between gap-4 flex-wrap">
              <div className="flex items-center gap-3">
                <div className="p-2.5 bg-teal-500/20 rounded-xl text-teal-300">
                  <PiggyBank className="w-5 h-5" />
                </div>
                <div>
                  <p className="text-[10px] font-black text-teal-300 uppercase tracking-widest">
                    Existing Saving Passbook Balance
                  </p>
                  <p className="text-xs text-slate-300 font-semibold mt-0.5">
                    Carried forward / refundable separately in Savings Passbook (future savings excluded).
                  </p>
                </div>
              </div>
              <div className="flex items-center gap-3">
                <span className="text-lg font-black text-white">{formatInr(selectedRecord.existing_saving_balance)}</span>
                <button
                  onClick={() => { setSelectedRecord(null); navigate('/savings'); }}
                  className="text-[10px] font-black uppercase text-teal-300 hover:text-white bg-teal-500/15 hover:bg-teal-500/30 border border-teal-500/30 px-2.5 py-1.5 rounded-xl flex items-center gap-1 transition-all"
                >
                  Passbook <ArrowRight className="w-3 h-3" />
                </button>
              </div>
            </div>

            {/* Audit Trail */}
            <div className="bg-white/[0.03] border border-white/10 rounded-2xl p-4 space-y-3 text-xs">
              <p className="text-[10px] font-black text-slate-400 uppercase tracking-widest">Audit &amp; Verification Info</p>
              <div className="grid grid-cols-1 sm:grid-cols-2 gap-3">
                <div className="bg-black/30 rounded-xl p-3 border border-white/5">
                  <p className="text-[9px] text-slate-500 font-bold uppercase mb-1 flex items-center gap-1">
                    <UserCheck className="w-3 h-3 text-indigo-400" /> Foreclosed By (RO)
                  </p>
                  <p className="font-black text-white uppercase">
                    {selectedRecord.foreclosed_by_name || 'N/A'} ({selectedRecord.foreclosed_by_staff_id || '—'})
                  </p>
                  <p className="text-[10px] text-slate-400 mt-0.5">{formatIstDateTime(selectedRecord.foreclosed_at)}</p>
                </div>
                <div className="bg-black/30 rounded-xl p-3 border border-white/5">
                  <p className="text-[9px] text-slate-500 font-bold uppercase mb-1 flex items-center gap-1">
                    <Building2 className="w-3 h-3 text-emerald-400" /> Manager Verification
                  </p>
                  {selectedRecord.manager_status === 'VERIFIED' ? (
                    <>
                      <p className="font-black text-emerald-400 uppercase">
                        {selectedRecord.verified_by_name || selectedRecord.verified_by || 'Manager'}
                      </p>
                      <p className="text-[10px] text-slate-400 mt-0.5">{formatIstDateTime(selectedRecord.verified_at)}</p>
                    </>
                  ) : (
                    <p className="font-bold text-amber-300">Pending Manager Verification</p>
                  )}
                </div>
              </div>

              {selectedRecord.remarks && (
                <div className="bg-black/30 rounded-xl p-3 border border-white/5">
                  <p className="text-[9px] text-slate-500 font-bold uppercase mb-1 flex items-center gap-1">
                    <FileText className="w-3 h-3 text-amber-400" /> RO Remarks
                  </p>
                  <p className="text-slate-200 font-semibold leading-relaxed">{selectedRecord.remarks}</p>
                </div>
              )}

              {selectedRecord.manager_remarks && selectedRecord.manager_status === 'VERIFIED' && (
                <div className="bg-emerald-500/5 rounded-xl p-3 border border-emerald-500/20">
                  <p className="text-[9px] text-emerald-400 font-bold uppercase mb-1">Manager Remarks</p>
                  <p className="text-emerald-200 font-semibold">{selectedRecord.manager_remarks}</p>
                </div>
              )}
            </div>

            {/* Verify & Approve Action */}
            {selectedRecord.manager_status !== 'VERIFIED' && (
              <div className="border-t border-white/10 pt-4 space-y-3">
                <div>
                  <label className="block text-[10px] font-black text-slate-400 uppercase tracking-widest mb-1.5">
                    Manager Verification Remarks (Optional)
                  </label>
                  <input
                    type="text"
                    value={managerRemarks}
                    onChange={(e) => setManagerRemarks(e.target.value)}
                    placeholder="e.g. Verified physical cash ₹10,395 with 25% waiver approval..."
                    className="w-full bg-[#05050a] border border-white/10 rounded-xl px-4 py-2.5 text-xs font-bold text-white focus:outline-none focus:border-emerald-500"
                  />
                </div>
                <div className="flex items-center justify-end gap-3">
                  <button
                    onClick={() => setSelectedRecord(null)}
                    className="px-4 py-2.5 bg-white/5 hover:bg-white/10 text-slate-300 font-bold text-xs rounded-xl transition-all"
                  >
                    Close
                  </button>
                  <button
                    disabled={verifyingLoanId === selectedRecord.loan_id}
                    onClick={() => handleVerifyForeclosure(selectedRecord)}
                    className="px-6 py-2.5 bg-gradient-to-r from-emerald-500 to-teal-500 hover:from-emerald-400 hover:to-teal-400 disabled:opacity-50 text-slate-950 font-black text-xs uppercase tracking-wider rounded-xl shadow-xl shadow-emerald-500/20 flex items-center gap-2 transition-all"
                  >
                    <CheckCircle2 className="w-4 h-4" />
                    {verifyingLoanId === selectedRecord.loan_id ? 'Verifying & Syncing...' : 'Verify & Approve Foreclosure'}
                  </button>
                </div>
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
