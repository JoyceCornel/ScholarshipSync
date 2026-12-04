// config.js - fixed lists and scoring rules shared by the whole backend

const COURSES = [
  'BS Computer Science', 'BS Information Technology', 'BS Civil Engineering', 'BS Electronics Engineering',
  'BS Mechanical Engineering', 'BS Electrical Engineering', 'BS Biology', 'BS Chemistry', 'BS Physics',
  'BS Applied Mathematics', 'BS Statistics', 'BS Nursing', 'BS Agriculture', 'BS Education',
  'BS Accountancy', 'BS Business Administration', 'BS Psychology', 'BA Communication'
];
const YEARS = ['1st year', '2nd year', '3rd year', '4th year', '5th year'];
const LOCATIONS = [
  'Batangas Province (All)',
  'Batangas City', 'Lipa City', 'Tanauan City', 'Santo Tomas City', 'Calaca City',
  'Agoncillo', 'Alitagtag', 'Balayan', 'Balete', 'Bauan', 'Calatagan', 'Cuenca',
  'Ibaan', 'Laurel', 'Lemery', 'Lian', 'Lobo', 'Mabini', 'Malvar', 'Mataasnakahoy',
  'Nasugbu', 'Padre Garcia', 'Rosario', 'San Jose', 'San Juan', 'San Luis',
  'San Nicolas', 'San Pascual', 'Santa Teresita', 'Taal', 'Talisay', 'Taysan',
  'Tingloy', 'Tuy'
];
const SCHOOL_TYPES = ['Public', 'Private'];

// Every document a student can upload, and its display name
const DOCS = {
  report_card: 'Report card / grade slip (Form 138 or TOR)',
  income_cert: 'Proof of household income (ITR / Payslip)',
  enrollment: 'Certificate of enrollment / registration',
  school_id: 'School ID',
  indigency_cert: 'Certificate of indigency',
  good_moral: 'Certificate of good moral character',
  birth_cert: 'PSA birth certificate',
  pwd_id: 'PWD ID',
  firstgen_affidavit: 'First-generation affidavit'
};
const GENERAL_DOCS = ['report_card', 'income_cert', 'enrollment', 'school_id', 'indigency_cert', 'good_moral', 'birth_cert']; // admin can require these
const PRIORITY_DOCS = { pwd: 'pwd_id', firstgen: 'firstgen_affidavit' }; // added when the student ticks the box

// Scoring criteria. "range" criteria use min/max values to turn a number into 0-100 points.
const CRITERIA = [
  { key: 'gwa', label: 'General average (GWA)', proof: 'report_card', range: true },
  { key: 'income', label: 'Income per person', proof: 'income_cert', range: true },
  { key: 'priority', label: 'Priority group', proof: 'priority', range: false },
  { key: 'essay', label: 'Essay', proof: null, range: false }
];
const DEFAULT_CRITERIA = [
  { key: 'gwa', enabled: true, weight: 40, min: 3, max: 1 },        // GWA 3.0 = 0 points, 1.0 = 100 points
  { key: 'income', enabled: true, weight: 30, min: 20000, max: 0 },  // 20,000 per person = 0 points, 0 = 100 points
  { key: 'priority', enabled: true, weight: 15, min: null, max: null },
  { key: 'essay', enabled: true, weight: 15, min: null, max: null }
];

// Household income bands used by the equity and analytics reports
const INCOME_BANDS = [
  ['Below ₱10,000', 0, 10000],
  ['₱10,000 – ₱19,999', 10000, 20000],
  ['₱20,000 – ₱39,999', 20000, 40000],
  ['₱40,000 – ₱79,999', 40000, 80000],
  ['₱80,000 and above', 80000, Infinity]
];

module.exports = { COURSES, YEARS, LOCATIONS, SCHOOL_TYPES, DOCS, GENERAL_DOCS, PRIORITY_DOCS, CRITERIA, DEFAULT_CRITERIA, INCOME_BANDS };