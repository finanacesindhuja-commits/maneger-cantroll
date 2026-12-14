import React, { useState, useEffect, useCallback } from 'react';
import { useNavigate } from 'react-router-dom';
import {
  FaCalendarAlt, FaCheckCircle, FaUserCircle, FaBars,
  FaChevronDown, FaChevronUp, FaSync, FaUsers, FaReceipt, FaExclamationTriangle
} from 'react-icons/fa';
import { API_URL } from '../config';
import Sidebar from '../components/Sidebar';

const getIstToday = () => new Date(Date.now() + 330 * 60000).toISOString().split('T')[0];

export default function Collections() {
  const navigate = useNavigate();
  const role = localStorage.getItem('role');
  const staffId = localStorage.getItem('staffId');
  const branch = localStorage.getItem('branch');

  if (role !== 'Manager') {
    return (
      <div className="min-h-screen flex items-center justify-center bg-[#0a0f1c] text-white flex-col gap-4">
        <h2 className="text-2xl font-bold text-red-500">Access Denied</h2>
        <p>You do not have manager privileges to view this page.</p>
        <button onClick={() => navigate('/login')} className="px-6 py-2 bg-indigo-600 rounded-lg hover:bg-indigo-500 transition">Return to Login</button>
      </div>
    );
  }

  const [monitorDate, setMonitorDate] = useState(getIstToday);
  const [isSidebarOpen, setIsSidebarOpen] = useState(false);
  const [expandedStaff, setExpandedStaff] = useState(null);
  const [expandedCenter, setExpandedCenter] = useState(null);
  const [loading, setLoading] = useState(true);
  const [receivingStaffId, setReceivingStaffId] = useState(null);
  const [performance, setPerformance] = useState([]);

  const fetchPerformance = useCallback(async (date, silent = false) => {
    if (!silent) setLoading(true);
    try {
      const res = await fetch(`${API_URL}/api/staff-daily-performance?date=${date}`);
      const data = await res.json();
      if (res.ok) setPerformance(data.staffPerformance || []);
    } catch (err) {
      console.error('Performance fetch error:', err);
    } finally {
      if (!silent) setLoading(false);
    }
  }, []);

  useEffect(() => {
    fetchPerformance(monitorDate);
    const interval = setInterval(() => {
      fetchPerformance(monitorDate, true);
    }, 10000);
    return () => clearInterval(interval);
  }, [monitorDate, fetchPerformance]);

  const handleAcceptStaff = async (staff) => {
    setReceivingStaffId(staff.staff_id);
    try {
      const payload = {
        staffId: staff.staff_id,
        scheduledDate: monitorDate,
        managerId: staffId,
        ...(Array.isArray(staff.pending_receive_ids) && staff.pending_receive_ids.length > 0
          ? { scheduleIds: staff.pending_receive_ids }
          : {})
      };
      const res = await fetch(`${API_URL}/api/schedules/receive-staff-bulk`, {
        method: 'PUT',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify(payload)
      });
      if (res.ok) fetchPerformance(monitorDate);
    } catch (err) {
      console.error('Staff accept error:', err);
    } finally {
      setReceivingStaffId(null);
    }
  };

  const totalTarget = performance.reduce((s, p) => s + (p.target || 0), 0);
  const totalRegularCollected = performance.reduce((s, p) => s + (p.regular_collected ?? p.collected ?? 0), 0);
  const totalOdEmi = performance.reduce((s, p) => s + (p.od_emi_collected || 0), 0);
  const totalAdvance = performance.reduce((s, p) => s + (p.advance_collected || 0), 0);
  const totalPenalty = performance.reduce((s, p) => s + (p.total_penalty ?? p.od_penalty ?? 0), 0);
  const grandTotalCollected = performance.reduce((s, p) => s + (p.total_collected ?? p.collected ?? 0), 0);
  const totalPending = performance.reduce((s, p) => s + (p.pending || 0), 0);

  const totalRegularScheduledBills = performance.reduce((s, p) => s + (p.regular_total_bills || 0), 0);
  const totalRegularPaidBills = performance.reduce((s, p) => s + (p.regular_paid_bills || 0), 0);
  const totalOdBills = performance.reduce((s, p) => s + (p.od_bills_count || 0), 0);
  const totalAdvanceBills = performance.reduce((s, p) => s + (p.advance_bills_count || 0), 0);
  const totalBillsEntered = totalRegularPaidBills + totalOdBills + totalAdvanceBills;

  const overallEfficiency = totalTarget > 0
    ? Math.round((performance.reduce((s, p) => s + (p.collected || 0), 0) / totalTarget) * 100)
    : (grandTotalCollected > 0 ? 100 : 0);

  const efficiencyColor = (e) => {
    if (e >= 80) return { bar: 'from-emerald-500 to-green-400', text: 'text-emerald-400', bg: 'bg-emerald-500/10 border-emerald-500/20' };
    if (e >= 50) return { bar: 'from-amber-500 to-orange-500', text: 'text-amber-400', bg: 'bg-amber-500/10 border-amber-500/20' };
    return { bar: 'from-red-500 to-rose-400', text: 'text-red-400', bg: 'bg-red-500/10 border-red-500/20' };
  };

  const renderExtraBillRow = (b, isAdvance = false) => {
    const lnNumber = b.member_no || (b.member_id ? `LN-${b.member_id}` : b.loan_id ? `LN-${b.loan_id}` : null);
    return (
      <div key={b.schedule_id} className="flex flex-col sm:flex-row sm:items-center justify-between gap-2 px-4 py-3 hover:bg-white/[0.02]">
        <div>
          <div className="flex items-center gap-2 flex-wrap">
            <p className="text-xs font-black text-white uppercase">{b.member_name}</p>
            {lnNumber && (
              <span className="text-[9px] font-mono font-black text-amber-400 bg-amber-500/10 border border-amber-500/20 px-1.5 py-0.5 rounded">
                {lnNumber}
              </span>
            )}
            <span className="text-[9px] font-bold text-indigo-300 bg-indigo-500/10 border border-indigo-500/20 px-2 py-0.5 rounded uppercase">
              {b.center_name}
            </span>
          </div>
          <div className="flex items-center gap-2 mt-1 flex-wrap">
            <span className={`text-[9px] font-black px-1.5 py-0.5 rounded uppercase border ${
              isAdvance
                ? 'text-cyan-300 bg-cyan-500/10 border-cyan-500/20'
                : 'text-amber-400 bg-amber-500/10 border-amber-500/20'
            }`}>
              {b.week_number ? `Wk ${b.week_number} • ` : ''}Due {b.scheduled_date}
            </span>
            {isAdvance ? (
              <span className="text-[9px] font-black px-1.5 py-0.5 rounded uppercase text-cyan-300 bg-cyan-500/10 border border-cyan-500/20">
                {b.days_early} Days Early
              </span>
            ) : b.days_late > 0 ? (
              <span className="text-[9px] font-black px-1.5 py-0.5 rounded uppercase text-rose-400 bg-rose-500/10 border border-rose-500/20">
                {b.days_late} Days Late
              </span>
            ) : null}
            <span className={`text-[9px] font-black px-1.5 py-0.5 rounded uppercase ${
              b.status === 'Received'
                ? 'text-emerald-400 bg-emerald-500/10'
                : 'text-amber-300 bg-amber-500/10'
            }`}>
              {b.status}
            </span>
          </div>
        </div>
        <div className="sm:text-right">
          <p className="text-sm font-black text-white">₹{b.collected.toLocaleString()}</p>
          {isAdvance ? (
            <p className="text-[10px] font-bold text-cyan-400">Advance EMI</p>
          ) : (
            <p className="text-[10px] font-bold text-slate-400">
              OD EMI <span className="text-amber-400">₹{b.emi_collected.toLocaleString()}</span>
              {b.penalty > 0 && (
                <> + Penalty <span className="text-rose-400">₹{b.penalty.toLocaleString()}</span></>
              )}
            </p>
          )}
        </div>
      </div>
    );
  };

  const renderMemberBillRow = (m, key, isPending = false) => {
    const lnNumber = m.member_no || (m.member_id ? `LN-${m.member_id}` : m.loan_id ? `LN-${m.loan_id}` : null);
    const isOtherDate = Boolean(m.paid_other_date);
    return (
      <div
        key={key}
        className={`flex justify-between items-center px-4 py-2.5 ${isPending ? 'bg-red-500/5' : isOtherDate ? 'bg-amber-500/5' : ''}`}
      >
        <div>
          <div className="flex items-center gap-2 flex-wrap">
            <p className="text-xs font-bold text-slate-300 uppercase">{m.member_name}</p>
            {lnNumber && (
              <span className="text-[9px] font-mono font-black text-amber-400 bg-amber-500/10 border border-amber-500/20 px-1.5 py-0.5 rounded tracking-wider">
                {lnNumber}
              </span>
            )}
          </div>
          <div className="flex items-center gap-2 mt-0.5 flex-wrap">
            {isOtherDate ? (
              <span className={`text-[9px] font-black px-1.5 py-0.5 rounded uppercase border ${
                m.paid_other_type === 'advance'
                  ? 'text-cyan-300 bg-cyan-500/10 border-cyan-500/20'
                  : 'text-amber-300 bg-amber-500/10 border-amber-500/20'
              }`}>
                {m.paid_other_type === 'advance' ? 'Paid Advance' : 'Paid Late'} ({m.paid_other_date})
              </span>
            ) : (
              <span className={`text-[9px] font-black px-1.5 py-0.5 rounded uppercase ${isPending ? 'text-slate-400 bg-white/10' : 'text-amber-400 bg-amber-500/10'}`}>
                {isPending ? 'Pending' : m.status}
              </span>
            )}
            {m.total_loan > 0 && (
              <span className={`text-[8px] font-black bg-white/5 px-1.5 py-0.5 rounded uppercase border border-white/5 ${isPending ? 'text-slate-500' : 'text-slate-400'}`}>
                Loan: ₹{m.total_loan.toLocaleString()}
              </span>
            )}
            {m.saving_amount > 0 && (
              <span className="text-[8px] font-black text-emerald-400 bg-emerald-500/10 px-1.5 py-0.5 rounded uppercase border border-emerald-500/20">
                EMI ₹{m.emi_amount} + Saving ₹{m.saving_amount}
              </span>
            )}
          </div>
        </div>
        <div className="text-right">
          <p className={`text-xs font-black ${isPending || isOtherDate ? 'text-slate-300' : 'text-white'}`}>₹{m.amount.toLocaleString()}</p>
          {isOtherDate ? (
            <p className="text-[9px] text-slate-400 font-bold">₹{(m.actual_collected_amount || m.amount).toLocaleString()} on {m.paid_other_date}</p>
          ) : !isPending && m.collected > 0 ? (
            <p className="text-[9px] text-emerald-400 font-bold">✓ ₹{m.collected.toLocaleString()}</p>
          ) : null}
        </div>
      </div>
    );
  };

  return (
    <div className="min-h-screen bg-[#0a0f1c] flex font-sans selection:bg-indigo-500/30">
      {isSidebarOpen && (
        <div
          className="fixed inset-0 bg-black/60 backdrop-blur-sm z-[60] lg:hidden"
          onClick={() => setIsSidebarOpen(false)}
        />
      )}

      <Sidebar isSidebarOpen={isSidebarOpen} setIsSidebarOpen={setIsSidebarOpen} />

      <main className="flex-1 lg:ml-72 p-4 md:p-8 min-w-0">

        {/* Header */}
        <header className="flex justify-between items-center mb-8 bg-white/[0.02] p-4 md:p-6 rounded-2xl md:rounded-3xl border border-white/5 backdrop-blur-md">
          <div className="flex items-center gap-3 md:gap-4">
            <button
              onClick={() => setIsSidebarOpen(true)}
              className="lg:hidden w-10 h-10 bg-white/5 rounded-xl flex items-center justify-center text-slate-400 border border-white/5 mr-1"
            >
              <FaBars />
            </button>
            <div className="w-10 h-10 md:w-14 md:h-14 bg-gradient-to-br from-indigo-500 to-purple-600 rounded-xl md:rounded-2xl flex items-center justify-center shadow-xl border border-white/10 shrink-0">
              <FaCalendarAlt className="text-white text-xl md:text-2xl" />
            </div>
            <div>
              <p className="text-[9px] md:text-[10px] text-indigo-400 font-black uppercase tracking-[0.2em] mb-0.5">{staffId} • {branch || 'General'}</p>
              <h1 className="text-lg md:text-2xl font-black text-white tracking-tight">Daily Collection Performance</h1>
            </div>
          </div>
          <div className="flex items-center gap-3">
            <span className="flex items-center gap-1.5 text-[10px] text-emerald-400 font-bold uppercase tracking-widest bg-emerald-500/10 border border-emerald-500/20 px-3 py-1.5 rounded-xl">
              <span className="w-1.5 h-1.5 bg-emerald-400 rounded-full animate-pulse"></span>
              Live
            </span>
            <button
              onClick={() => fetchPerformance(monitorDate)}
              className="p-3 bg-white/5 rounded-xl border border-white/5 text-slate-400 hover:text-indigo-400 transition-all hover:rotate-180 duration-300"
              title="Refresh Data"
            >
              <FaSync />
            </button>
          </div>
        </header>

        {/* Date Picker + Bill Count Summary */}
        <div className="flex flex-col md:flex-row gap-4 mb-6 items-start md:items-center justify-between">
          <div className="flex items-center gap-3 bg-[#0a0f1c] p-2 rounded-2xl border border-white/10 shadow-inner self-start">
            <label className="text-[9px] font-black text-slate-500 uppercase px-3">Collection Date</label>
            <input
              type="date"
              value={monitorDate}
              onChange={(e) => setMonitorDate(e.target.value)}
              className="bg-white/5 border-none rounded-xl px-4 py-2 text-white text-xs font-bold focus:ring-0 cursor-pointer hover:bg-white/10 transition-all font-mono"
            />
          </div>

          <div className="flex flex-wrap items-center gap-2 md:gap-3">
            <span className="inline-flex items-center gap-2 text-[10px] font-black uppercase tracking-wider px-3 py-2 rounded-xl bg-white/[0.04] border border-white/10 text-slate-300">
              <FaReceipt className="text-indigo-400" />
              Total Bills Entered: <span className="text-white">{totalBillsEntered}</span>
              <span className="text-slate-500">({totalRegularPaidBills} Reg + {totalOdBills} OD{totalAdvanceBills > 0 ? ` + ${totalAdvanceBills} Adv` : ''})</span>
            </span>
            <span className="inline-flex items-center gap-2 text-[10px] font-black uppercase tracking-wider px-3 py-2 rounded-xl bg-red-500/10 border border-red-500/20 text-red-300">
              Regular Pending: ₹{totalPending.toLocaleString()}
            </span>
            <div className="text-right hidden md:block ml-2">
              <p className="text-[10px] text-slate-500 uppercase font-bold tracking-widest">{performance.length} Active Staff</p>
              <p className="text-xs text-indigo-400 font-black uppercase tracking-wider mt-0.5">{new Date(monitorDate + 'T00:00:00').toLocaleDateString('en-IN', { weekday: 'long', day: 'numeric', month: 'short' })}</p>
            </div>
          </div>
        </div>

        {/* KPI Cards: Target | Regular | OD | Penalty | Advance | Grand Total Cash */}
        <div className="grid grid-cols-2 md:grid-cols-3 xl:grid-cols-6 gap-4 mb-8">
          {/* 1. Today Target */}
          <div className="bg-white/[0.04] border border-white/10 rounded-3xl p-5 relative overflow-hidden">
            <div className="absolute -right-6 -top-6 w-20 h-20 bg-slate-500/10 rounded-full blur-2xl" />
            <p className="text-[10px] text-slate-400 font-black uppercase tracking-widest mb-1">Regular Target</p>
            <h3 className="text-2xl font-black text-white tracking-tighter">₹{totalTarget.toLocaleString()}</h3>
            <p className="text-[9px] text-slate-500 uppercase font-bold mt-2">{totalRegularScheduledBills} Bills Scheduled</p>
          </div>

          {/* 2. Regular Collection */}
          <div className="bg-white/[0.04] border border-emerald-500/20 rounded-3xl p-5 relative overflow-hidden">
            <div className="absolute -right-6 -top-6 w-20 h-20 bg-emerald-500/10 rounded-full blur-2xl" />
            <p className="text-[10px] text-emerald-400 font-black uppercase tracking-widest mb-1">Regular Collection</p>
            <h3 className="text-2xl font-black text-emerald-400 tracking-tighter">₹{totalRegularCollected.toLocaleString()}</h3>
            <p className="text-[9px] text-emerald-400/70 uppercase font-bold mt-2">{totalRegularPaidBills} / {totalRegularScheduledBills} Bills • {overallEfficiency}%</p>
          </div>

          {/* 3. OD Collection */}
          <div className="bg-white/[0.04] border border-amber-500/20 rounded-3xl p-5 relative overflow-hidden">
            <div className="absolute -right-6 -top-6 w-20 h-20 bg-amber-500/10 rounded-full blur-2xl" />
            <p className="text-[10px] text-amber-400 font-black uppercase tracking-widest mb-1">OD Collection</p>
            <h3 className="text-2xl font-black text-amber-400 tracking-tighter">₹{totalOdEmi.toLocaleString()}</h3>
            <p className="text-[9px] text-amber-400/70 uppercase font-bold mt-2">{totalOdBills} OD Bills Recovered</p>
          </div>

          {/* 4. Penalty */}
          <div className="bg-white/[0.04] border border-rose-500/20 rounded-3xl p-5 relative overflow-hidden">
            <div className="absolute -right-6 -top-6 w-20 h-20 bg-rose-500/10 rounded-full blur-2xl" />
            <p className="text-[10px] text-rose-400 font-black uppercase tracking-widest mb-1">Penalty (Late Fee)</p>
            <h3 className="text-2xl font-black text-rose-400 tracking-tighter">₹{totalPenalty.toLocaleString()}</h3>
            <p className="text-[9px] text-rose-400/70 uppercase font-bold mt-2">Late Charges Collected</p>
          </div>

          {/* 5. Advance Collection */}
          <div className="bg-white/[0.04] border border-cyan-500/20 rounded-3xl p-5 relative overflow-hidden">
            <div className="absolute -right-6 -top-6 w-20 h-20 bg-cyan-500/10 rounded-full blur-2xl" />
            <p className="text-[10px] text-cyan-400 font-black uppercase tracking-widest mb-1">Advance Collection</p>
            <h3 className="text-2xl font-black text-cyan-400 tracking-tighter">₹{totalAdvance.toLocaleString()}</h3>
            <p className="text-[9px] text-cyan-400/70 uppercase font-bold mt-2">{totalAdvanceBills} Future Bills Early</p>
          </div>

          {/* 6. Grand Total Cash (Regular + OD + Penalty + Advance) */}
          <div className="bg-gradient-to-br from-indigo-600 to-purple-700 rounded-3xl p-5 shadow-xl shadow-indigo-500/20 relative overflow-hidden">
            <div className="absolute -right-6 -top-6 w-24 h-24 bg-white/10 rounded-full blur-2xl" />
            <p className="text-[10px] text-white/80 font-black uppercase tracking-widest mb-1">Total Cash (All)</p>
            <h3 className="text-2xl font-black text-white tracking-tighter">₹{grandTotalCollected.toLocaleString()}</h3>
            <p className="text-[9px] text-white/75 uppercase font-bold mt-2">
              Reg + OD + Pen + Adv • {totalBillsEntered} Bills
            </p>
          </div>
        </div>

        {/* Staff Performance List */}
        <div className="bg-white/[0.02] backdrop-blur-xl border border-white/5 rounded-[2.5rem] overflow-hidden shadow-2xl">
          <div className="overflow-x-auto">

          {/* Table Header */}
          <div className="hidden md:grid md:min-w-[840px] grid-cols-[minmax(190px,2.2fr)_minmax(110px,1.2fr)_minmax(115px,1.3fr)_minmax(130px,1.5fr)_minmax(115px,1.3fr)_minmax(140px,1.5fr)] gap-4 px-6 lg:px-8 py-4 border-b border-white/5 bg-white/[0.01] items-center">
            <div className="text-[10px] font-black text-slate-500 uppercase tracking-widest">Staff</div>
            <div className="text-[10px] font-black text-slate-500 uppercase tracking-widest text-center">Bills Today</div>
            <div className="text-[10px] font-black text-slate-500 uppercase tracking-widest text-right">Regular</div>
            <div className="text-[10px] font-black text-slate-500 uppercase tracking-widest text-right">OD + Penalty</div>
            <div className="text-[10px] font-black text-indigo-400 uppercase tracking-widest text-right">Total Cash</div>
            <div className="text-[10px] font-black text-slate-500 uppercase tracking-widest text-right">Action</div>
          </div>

          {loading ? (
            <div className="flex flex-col items-center justify-center py-24 gap-4">
              <div className="animate-spin rounded-full h-10 w-10 border-t-2 border-b-2 border-indigo-500" />
              <p className="text-slate-500 text-xs font-bold uppercase tracking-widest">Loading performance data...</p>
            </div>
          ) : performance.length === 0 ? (
            <div className="py-24 text-center">
              <FaCalendarAlt className="mx-auto text-slate-700 mb-4 opacity-20" size={40} />
              <p className="text-slate-600 font-bold uppercase tracking-widest text-[11px]">No collection schedules or OD collections for this date</p>
            </div>
          ) : (
            <div className="divide-y divide-white/5">
              {performance.map((staff) => {
                const col = efficiencyColor(staff.efficiency);
                const isExpanded = expandedStaff === staff.staff_id;
                const allRegularMembers = (staff.centers || []).flatMap(c => c.members || []);
                const odBills = staff.od_bills || [];
                const advanceBills = staff.advance_bills || [];
                const hasPaid =
                  allRegularMembers.some(m => !m.paid_other_date && (m.status === 'Paid' || m.status === 'Partial')) ||
                  odBills.some(b => b.status === 'Paid' || b.status === 'Partial') ||
                  advanceBills.some(b => b.status === 'Paid' || b.status === 'Partial');
                const hasReceived =
                  allRegularMembers.some(m => !m.paid_other_date && m.status === 'Received') ||
                  odBills.some(b => b.status === 'Received') ||
                  advanceBills.some(b => b.status === 'Received');

                const regCollected = staff.regular_collected ?? staff.collected ?? 0;
                const odEmi = staff.od_emi_collected || 0;
                const advCollected = staff.advance_collected || 0;
                const penaltyAmt = staff.total_penalty ?? staff.od_penalty ?? 0;
                const totalCash = staff.total_collected ?? (regCollected + odEmi + penaltyAmt + advCollected);
                const regPaidBills = staff.regular_paid_bills || 0;
                const regTotalBills = staff.regular_total_bills || 0;
                const odBillsCount = staff.od_bills_count || 0;
                const advBillsCount = staff.advance_bills_count || 0;
                const totalStaffBills = staff.total_bills_entered ?? (regPaidBills + odBillsCount + advBillsCount);

                return (
                  <div key={staff.staff_id}>
                    {/* Staff Row */}
                    <div
                      className={`grid grid-cols-2 md:min-w-[840px] md:grid-cols-[minmax(190px,2.2fr)_minmax(110px,1.2fr)_minmax(115px,1.3fr)_minmax(130px,1.5fr)_minmax(115px,1.3fr)_minmax(140px,1.5fr)] gap-4 px-5 md:px-6 lg:px-8 py-5 md:py-6 cursor-pointer transition-all hover:bg-white/[0.02] items-center ${isExpanded ? 'bg-white/[0.03]' : ''}`}
                      onClick={() => {
                        setExpandedStaff(isExpanded ? null : staff.staff_id);
                        setExpandedCenter(null);
                      }}
                    >
                      {/* Staff Info */}
                      <div className="col-span-2 md:col-span-1 min-w-0 flex items-center gap-3">
                        <div className="w-11 h-11 bg-gradient-to-br from-indigo-600 to-purple-600 rounded-2xl flex items-center justify-center shrink-0 shadow-lg shadow-indigo-500/20">
                          <FaUserCircle className="text-white text-xl" />
                        </div>
                        <div className="min-w-0">
                          <p className="font-black text-white text-sm uppercase tracking-tight truncate">{staff.staff_name}</p>
                          <div className="flex items-center gap-2 mt-0.5 flex-wrap">
                            <span className="text-[9px] font-black text-indigo-400 bg-indigo-500/10 px-2 py-0.5 rounded border border-indigo-500/20">{staff.staff_id}</span>
                            <span className="text-[9px] text-slate-500 font-bold">{staff.branch}</span>
                            <span className="text-[9px] text-slate-400 font-bold flex items-center gap-1">
                              <FaUsers size={9} className="text-indigo-400" /> {staff.centers.length} Ctr
                            </span>
                          </div>
                        </div>
                      </div>

                      {/* Bills Count Today (Desktop) */}
                      <div className="hidden md:flex min-w-0 flex-col items-center justify-center">
                        <span className="inline-flex items-center gap-1.5 text-xs font-black text-white bg-white/5 border border-white/10 px-3 py-1.5 rounded-xl whitespace-nowrap">
                          <FaReceipt className="text-indigo-400" size={11} />
                          {totalStaffBills} Bills
                        </span>
                        <span className="text-[9px] font-bold text-slate-400 mt-1 text-center">
                          {regPaidBills}/{regTotalBills} Reg{odBillsCount > 0 ? ` • ${odBillsCount} OD` : ''}{advBillsCount > 0 ? ` • ${advBillsCount} Adv` : ''}
                        </span>
                      </div>

                      {/* Regular Collected (Desktop) */}
                      <div className="hidden md:flex min-w-0 flex-col items-end justify-center">
                        <p className={`text-base font-black tracking-tight ${col.text}`}>₹{regCollected.toLocaleString()}</p>
                        <p className="text-[9px] text-slate-500 font-bold">
                          of ₹{(staff.target || 0).toLocaleString()} ({staff.efficiency}%)
                        </p>
                      </div>

                      {/* OD + Penalty + Adv (Desktop) */}
                      <div className="hidden md:flex min-w-0 flex-col items-end justify-center">
                        <p className={`text-base font-black tracking-tight ${odEmi > 0 ? 'text-amber-400' : 'text-slate-600'}`}>
                          ₹{odEmi.toLocaleString()}
                        </p>
                        <p className={`text-[9px] font-bold ${penaltyAmt > 0 ? 'text-rose-400' : 'text-slate-600'}`}>
                          + ₹{penaltyAmt.toLocaleString()} Pen{advCollected > 0 ? <span className="text-cyan-400"> • +₹{advCollected.toLocaleString()} Adv</span> : ''}
                        </p>
                      </div>

                      {/* Total Cash (Desktop) */}
                      <div className="hidden md:flex min-w-0 flex-col items-end justify-center">
                        <p className="text-lg font-black text-white tracking-tight bg-indigo-500/10 border border-indigo-500/20 px-3 py-1 rounded-xl whitespace-nowrap">
                          ₹{totalCash.toLocaleString()}
                        </p>
                        <p className="text-[8px] text-indigo-300/70 font-bold uppercase tracking-wider mt-1">
                          Reg + OD + Pen{advCollected > 0 ? ' + Adv' : ''}
                        </p>
                      </div>

                      {/* Mobile Summary */}
                      <div className="col-span-2 md:hidden grid grid-cols-2 gap-2 bg-white/[0.03] border border-white/5 rounded-2xl p-3 mt-1">
                        <div>
                          <p className="text-[9px] text-slate-500 uppercase font-bold">Bills Entered</p>
                          <p className="text-xs font-black text-white">
                            {totalStaffBills} Bills ({regPaidBills} Reg + {odBillsCount} OD{advBillsCount > 0 ? ` + ${advBillsCount} Adv` : ''})
                          </p>
                        </div>
                        <div className="text-right">
                          <p className="text-[9px] text-indigo-400 uppercase font-bold">Total Cash</p>
                          <p className="text-sm font-black text-white">₹{totalCash.toLocaleString()}</p>
                        </div>
                        <div>
                          <p className="text-[9px] text-slate-500 uppercase font-bold">Regular</p>
                          <p className={`text-xs font-black ${col.text}`}>₹{regCollected.toLocaleString()} / ₹{(staff.target || 0).toLocaleString()}</p>
                        </div>
                        <div className="text-right">
                          <p className="text-[9px] text-slate-500 uppercase font-bold">OD + Pen{advCollected > 0 ? ' + Adv' : ''}</p>
                          <p className="text-xs font-black text-amber-400">
                            ₹{odEmi.toLocaleString()} <span className="text-rose-400">+ ₹{penaltyAmt.toLocaleString()}</span>
                            {advCollected > 0 && <span className="text-cyan-400"> + ₹{advCollected.toLocaleString()}</span>}
                          </p>
                        </div>
                        <div className="col-span-2 flex items-center justify-between pt-2 border-t border-white/5">
                          <span className={`text-[10px] font-black ${col.text}`}>{staff.efficiency}% Efficiency</span>
                          {hasPaid ? (
                            <button
                              disabled={receivingStaffId === staff.staff_id}
                              onClick={(e) => { e.stopPropagation(); handleAcceptStaff(staff); }}
                              className="px-3 py-1.5 bg-emerald-500 hover:bg-emerald-400 disabled:opacity-50 text-white rounded-xl text-[9px] font-black uppercase tracking-widest flex items-center gap-1"
                            >
                              <FaCheckCircle size={9} /> {receivingStaffId === staff.staff_id ? 'Saving...' : 'Receive'}
                            </button>
                          ) : hasReceived ? (
                            <span className="text-[9px] font-black uppercase px-2.5 py-1 rounded-lg border text-emerald-400 bg-emerald-500/10 border-emerald-500/20 flex items-center gap-1">
                              <FaCheckCircle size={9} /> Received
                            </span>
                          ) : (
                            <span className="text-[9px] font-black uppercase px-2 py-1 rounded text-slate-500 bg-white/5 border border-white/10">
                              Waiting
                            </span>
                          )}
                        </div>
                      </div>

                      {/* Action (Desktop) */}
                      <div className="hidden md:flex min-w-0 items-center justify-end gap-2">
                        {hasPaid ? (
                          <button
                            disabled={receivingStaffId === staff.staff_id}
                            onClick={(e) => { e.stopPropagation(); handleAcceptStaff(staff); }}
                            className="px-3 py-2 bg-emerald-500 hover:bg-emerald-400 disabled:opacity-50 text-white rounded-xl text-[9px] font-black uppercase tracking-widest shadow-lg shadow-emerald-500/20 transition-all flex items-center gap-1 whitespace-nowrap shrink-0"
                          >
                            <FaCheckCircle size={9} /> {receivingStaffId === staff.staff_id ? '...' : 'Receive'}
                          </button>
                        ) : hasReceived ? (
                          <span className="text-[9px] font-black uppercase px-2.5 py-1.5 rounded-lg border text-emerald-400 bg-emerald-500/10 border-emerald-500/20 flex items-center gap-1 whitespace-nowrap shrink-0">
                            <FaCheckCircle size={9} /> Received
                          </span>
                        ) : (
                          <span className="text-[9px] font-black uppercase px-2.5 py-1.5 rounded-lg text-slate-500 bg-white/5 border border-white/10 whitespace-nowrap shrink-0">
                            Waiting
                          </span>
                        )}
                        {isExpanded ? <FaChevronUp className="text-slate-500 shrink-0" size={12} /> : <FaChevronDown className="text-slate-500 shrink-0" size={12} />}
                      </div>
                    </div>

                    {/* Expanded Breakdown */}
                    {isExpanded && (
                      <div className="bg-black/30 border-t border-white/5 px-5 md:px-10 py-6 space-y-6">

                        {/* Staff Daily Breakdown Banner */}
                        <div className="grid grid-cols-2 sm:grid-cols-6 gap-3 bg-white/[0.03] border border-white/10 rounded-2xl p-4">
                          <div>
                            <p className="text-[9px] font-black text-slate-500 uppercase tracking-widest">Total Bills Entered</p>
                            <p className="text-sm font-black text-white mt-0.5">{totalStaffBills} Bills</p>
                            <p className="text-[9px] text-slate-400 font-semibold">{regPaidBills} Reg + {odBillsCount} OD{advBillsCount > 0 ? ` + ${advBillsCount} Adv` : ''}</p>
                          </div>
                          <div>
                            <p className="text-[9px] font-black text-emerald-400 uppercase tracking-widest">Regular Collection</p>
                            <p className="text-sm font-black text-emerald-400 mt-0.5">₹{regCollected.toLocaleString()}</p>
                            <p className="text-[9px] text-slate-400 font-semibold">{regPaidBills} / {regTotalBills} bills</p>
                          </div>
                          <div>
                            <p className="text-[9px] font-black text-amber-400 uppercase tracking-widest">OD Collection</p>
                            <p className="text-sm font-black text-amber-400 mt-0.5">₹{odEmi.toLocaleString()}</p>
                            <p className="text-[9px] text-slate-400 font-semibold">{odBillsCount} overdue bills</p>
                          </div>
                          <div>
                            <p className="text-[9px] font-black text-rose-400 uppercase tracking-widest">Penalty (Late Fee)</p>
                            <p className="text-sm font-black text-rose-400 mt-0.5">₹{penaltyAmt.toLocaleString()}</p>
                            <p className="text-[9px] text-slate-400 font-semibold">Late fee collected</p>
                          </div>
                          <div>
                            <p className="text-[9px] font-black text-cyan-400 uppercase tracking-widest">Advance Collection</p>
                            <p className="text-sm font-black text-cyan-400 mt-0.5">₹{advCollected.toLocaleString()}</p>
                            <p className="text-[9px] text-slate-400 font-semibold">{advBillsCount} early bills</p>
                          </div>
                          <div>
                            <p className="text-[9px] font-black text-indigo-400 uppercase tracking-widest">Grand Total Cash</p>
                            <p className="text-base font-black text-white mt-0.5">₹{totalCash.toLocaleString()}</p>
                            <p className="text-[9px] text-indigo-300/70 font-semibold">Reg + OD + Pen + Adv</p>
                          </div>
                        </div>

                        {/* Section 1: OD Bills & Penalty Collected Today */}
                        {odBills.length > 0 && (
                          <div>
                            <p className="text-[10px] font-black text-amber-400 uppercase tracking-widest mb-3 flex items-center gap-2">
                              <FaExclamationTriangle className="text-amber-400" size={11} />
                              OD Bills &amp; Penalty Collected Today — {odBills.length} Bills (OD ₹{odEmi.toLocaleString()} + Penalty ₹{penaltyAmt.toLocaleString()} = ₹{(odEmi + penaltyAmt).toLocaleString()})
                            </p>
                            <div className="bg-white/[0.03] border border-amber-500/20 rounded-2xl divide-y divide-white/5 overflow-hidden">
                              {odBills.map((b) => renderExtraBillRow(b, false))}
                            </div>
                          </div>
                        )}

                        {/* Section 2: Advance Bills Collected Today */}
                        {advanceBills.length > 0 && (
                          <div>
                            <p className="text-[10px] font-black text-cyan-400 uppercase tracking-widest mb-3 flex items-center gap-2">
                              <FaCalendarAlt className="text-cyan-400" size={11} />
                              Advance Bills Collected Today — {advanceBills.length} Bills (Total ₹{advCollected.toLocaleString()})
                            </p>
                            <div className="bg-white/[0.03] border border-cyan-500/20 rounded-2xl divide-y divide-white/5 overflow-hidden">
                              {advanceBills.map((b) => renderExtraBillRow(b, true))}
                            </div>
                          </div>
                        )}

                        {/* Section 2: Regular Center-wise Breakdown */}
                        <div>
                          <p className="text-[10px] font-black text-slate-500 uppercase tracking-widest mb-4 flex items-center gap-2">
                            <span className="w-1.5 h-1.5 bg-indigo-500 rounded-full inline-block" />
                            Regular Center-wise Breakdown — {staff.staff_name}
                          </p>

                          {staff.centers.length === 0 ? (
                            <div className="bg-white/[0.02] border border-white/5 rounded-2xl p-6 text-center text-xs font-bold text-slate-500 uppercase tracking-wider">
                              No regular centers scheduled for {monitorDate} (OD collections only)
                            </div>
                          ) : (
                            <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
                              {staff.centers.map((center) => {
                                const cEff = center.target > 0 ? Math.round((center.collected / center.target) * 100) : 0;
                                const cCol = efficiencyColor(cEff);
                                const isCenterExpanded = expandedCenter === `${staff.staff_id}_${center.center_id}`;

                                return (
                                  <div
                                    key={center.center_id}
                                    className="bg-white/[0.03] border border-white/10 rounded-2xl overflow-hidden hover:border-indigo-500/30 transition-all"
                                  >
                                    {/* Center Header */}
                                    <div
                                      className="p-4 cursor-pointer"
                                      onClick={() => setExpandedCenter(isCenterExpanded ? null : `${staff.staff_id}_${center.center_id}`)}
                                    >
                                      <div className="flex justify-between items-start mb-3">
                                        <div>
                                          <div className="flex items-center gap-2">
                                            <h4 className="text-white font-black text-sm uppercase tracking-tight">{center.center_name}</h4>
                                            {center.week_number && (
                                              <span className="text-[9px] font-black px-1.5 py-0.5 rounded uppercase text-indigo-400 bg-indigo-500/10 border border-indigo-500/20">Week {center.week_number}</span>
                                            )}
                                          </div>
                                          <p className="text-[9px] text-slate-500 font-bold mt-0.5">{center.members.length} members</p>
                                        </div>
                                        <span className={`text-[10px] font-black px-2 py-1 rounded-lg border ${cCol.bg} ${cCol.text}`}>{cEff}%</span>
                                      </div>

                                      <div className="flex justify-between text-xs mb-2">
                                        <div>
                                          <p className="text-[9px] text-slate-500 uppercase font-bold">Target</p>
                                          <p className="font-black text-white">₹{center.target.toLocaleString()}</p>
                                        </div>
                                        <div className="text-right">
                                          <p className="text-[9px] text-slate-500 uppercase font-bold">Collected</p>
                                          <p className={`font-black ${cCol.text}`}>₹{center.collected.toLocaleString()}</p>
                                        </div>
                                      </div>

                                      <div className="w-full h-1.5 bg-white/5 rounded-full overflow-hidden">
                                        <div
                                          className={`h-full bg-gradient-to-r ${cCol.bar} rounded-full transition-all duration-700`}
                                          style={{ width: `${Math.min(cEff, 100)}%` }}
                                        />
                                      </div>
                                    </div>

                                    {/* Member Breakdown */}
                                    {isCenterExpanded && (() => {
                                      const collectedMembers = center.members.filter(
                                        m => !m.paid_other_date && (m.status === 'Paid' || m.status === 'Received' || m.status === 'Partial')
                                      );
                                      const otherDatePaidMembers = center.members.filter(
                                        m => Boolean(m.paid_other_date)
                                      );
                                      const pendingMembers = center.members.filter(
                                        m => !m.paid_other_date && (m.status === 'Approved' || m.status === 'Pending')
                                      );
                                      return (
                                        <div className="border-t border-white/5">
                                          <div className="px-4 py-2 bg-white/[0.02] flex items-center gap-2">
                                            <span className="w-1.5 h-1.5 bg-emerald-400 rounded-full inline-block animate-pulse" />
                                            <span className="text-[9px] font-black text-emerald-400 uppercase tracking-widest">
                                              Collection Control Bills (Paid on {monitorDate})
                                            </span>
                                            <span className="ml-auto text-[9px] font-black text-slate-500 bg-white/5 px-2 py-0.5 rounded">
                                              {collectedMembers.length} / {center.members.length} bills
                                            </span>
                                          </div>

                                          {collectedMembers.length === 0 ? (
                                            <div className="flex flex-col items-center py-5 gap-1 opacity-60">
                                              <span className="text-2xl">📋</span>
                                              <p className="text-[10px] text-slate-500 font-bold uppercase tracking-widest">
                                                No bills collected on this date
                                              </p>
                                            </div>
                                          ) : (
                                            <div className="divide-y divide-white/5 border-b border-white/5">
                                              {collectedMembers.map((m, idx) => renderMemberBillRow(m, idx, false))}
                                            </div>
                                          )}

                                          {otherDatePaidMembers.length > 0 && (
                                            <>
                                              <div className="px-4 py-2 bg-white/[0.02] flex items-center gap-2">
                                                <span className="w-1.5 h-1.5 bg-amber-400 rounded-full inline-block" />
                                                <span className="text-[9px] font-black text-amber-400 uppercase tracking-widest">
                                                  Collected on Another Date
                                                </span>
                                                <span className="ml-auto text-[9px] font-black text-slate-500 bg-white/5 px-2 py-0.5 rounded">
                                                  {otherDatePaidMembers.length} bills
                                                </span>
                                              </div>
                                              <div className="divide-y divide-white/5 border-b border-white/5 opacity-85">
                                                {otherDatePaidMembers.map((m, idx) => renderMemberBillRow(m, `o-${idx}`, false))}
                                              </div>
                                            </>
                                          )}

                                          {pendingMembers.length > 0 && (
                                            <>
                                              <div className="px-4 py-2 bg-white/[0.02] flex items-center gap-2">
                                                <span className="w-1.5 h-1.5 bg-red-400 rounded-full inline-block" />
                                                <span className="text-[9px] font-black text-red-400 uppercase tracking-widest">
                                                  Pending Bills (Not Paid)
                                                </span>
                                                <span className="ml-auto text-[9px] font-black text-slate-500 bg-white/5 px-2 py-0.5 rounded">
                                                  {pendingMembers.length} bills
                                                </span>
                                              </div>
                                              <div className="divide-y divide-white/5 opacity-70">
                                                {pendingMembers.map((m, idx) => renderMemberBillRow(m, `p-${idx}`, true))}
                                              </div>
                                            </>
                                          )}
                                        </div>
                                      );
                                    })()}
                                  </div>
                                );
                              })}
                            </div>
                          )}
                        </div>
                      </div>
                    )}
                  </div>
                );
              })}
            </div>
          )}
          </div>
        </div>
      </main>
    </div>
  );
}
