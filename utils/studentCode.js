// One place that builds Student IDs, so the Students form and the yearly promotion agree.
// Format:  PREFIX/CLASS/ARM/2027-28/001
const codePart = (t, n) => (t || '').toUpperCase().replace(/[^A-Z0-9]/g, '').slice(0, n).padEnd(n, 'X');
const nameForCode = (t) => String(t || '').replace(/\s+/g, '');

// 2026/2027 -> 2026-27
function shortSession(name) {
  const m = /^(\d{4})\/(\d{4})$/.exec(name || '');
  return m ? `${m[1]}-${m[2].slice(2)}` : String(name || '').replace(/[^A-Za-z0-9]+/g, '-');
}

const codePrefix = ({ schoolName, className, armName, session }) =>
  `${codePart(schoolName, 3)}/${nameForCode(className)}/${nameForCode(armName)}/${shortSession(session)}/`;

module.exports = { codePart, nameForCode, shortSession, codePrefix };