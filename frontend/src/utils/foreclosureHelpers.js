export const COLLECTION_API_URL = 'https://calloction.onrender.com';

export const getIstToday = () =>
  new Date(Date.now() + 330 * 60000).toISOString().split('T')[0];

export const toIstDateStr = (isoOrDate) => {
  if (!isoOrDate) return '';
  const dt = new Date(isoOrDate);
  if (Number.isNaN(dt.getTime())) return '';
  return new Date(dt.getTime() + 330 * 60000).toISOString().split('T')[0];
};

export const formatIstDateTime = (isoStr) => {
  if (!isoStr) return '—';
  const dt = new Date(isoStr);
  if (Number.isNaN(dt.getTime())) return '—';
  return dt.toLocaleString('en-IN', {
    timeZone: 'Asia/Kolkata',
    day: '2-digit',
    month: 'short',
    year: 'numeric',
    hour: '2-digit',
    minute: '2-digit',
    hour12: true
  });
};

/**
 * Formats an array of week numbers into compact ranges like "W2–W15" or "W2–W5, W7, W9–W12".
 */
export const formatWeekRanges = (weekNumbers) => {
  const nums = [...new Set((Array.isArray(weekNumbers) ? weekNumbers : []).map(Number).filter(n => Number.isFinite(n)))].sort((a, b) => a - b);
  if (nums.length === 0) return '—';

  const ranges = [];
  let start = nums[0];
  let end = nums[0];

  for (let i = 1; i < nums.length; i++) {
    if (nums[i] === end + 1) {
      end = nums[i];
    } else {
      ranges.push(start === end ? `W${start}` : `W${start}–W${end}`);
      start = nums[i];
      end = nums[i];
    }
  }
  ranges.push(start === end ? `W${start}` : `W${start}–W${end}`);
  return ranges.join(', ');
};

export const formatInr = (val) => `₹${(Number(val) || 0).toLocaleString('en-IN')}`;
