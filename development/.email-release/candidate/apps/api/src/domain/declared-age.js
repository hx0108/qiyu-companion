'use strict';

function ageInShanghai(birthDate, now = new Date()) {
  if (typeof birthDate !== 'string' || !/^\d{4}-\d{2}-\d{2}$/.test(birthDate) || birthDate.startsWith('0000')) return null;
  const parsed = new Date(birthDate + 'T00:00:00Z');
  if (!Number.isFinite(parsed.getTime()) || parsed.toISOString().slice(0, 10) !== birthDate) return null;
  const today = new Date(now.getTime() + 8 * 3600000).toISOString().slice(0, 10);
  if (birthDate > today) return null;
  const yearDifference = Number(today.slice(0, 4)) - Number(birthDate.slice(0, 4));
  return yearDifference - Number(today.slice(5) < birthDate.slice(5));
}

module.exports = { ageInShanghai };
