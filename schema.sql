-- Scholarship Sync — MariaDB / MySQL Database Schema
-- Compatible with MariaDB 10.4+ and MySQL 8.0+
-- Import via phpMyAdmin, MySQL Workbench, or:
--   mysql -u root -p < schema.sql

CREATE DATABASE IF NOT EXISTS `scholarship_sync`
  CHARACTER SET utf8mb4
  COLLATE utf8mb4_unicode_ci;

USE `scholarship_sync`;

-- -----------------------------------------------------
-- 1. Users (students & administrators)
-- -----------------------------------------------------
CREATE TABLE IF NOT EXISTS `users` (
  `id` VARCHAR(36) NOT NULL,
  `role` ENUM('student', 'admin') NOT NULL,
  `name` VARCHAR(120) NOT NULL,
  `email` VARCHAR(191) NOT NULL,
  `password` VARCHAR(255) NOT NULL,
  `course` VARCHAR(100) NULL DEFAULT NULL,
  `year` VARCHAR(30) NULL DEFAULT NULL,
  `school` VARCHAR(150) NULL DEFAULT NULL,
  `consentAt` VARCHAR(40) NULL DEFAULT NULL,
  `createdAt` TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_users_email` (`email`),
  KEY `idx_users_role` (`role`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- -----------------------------------------------------
-- 2. Scholarships
-- -----------------------------------------------------
CREATE TABLE IF NOT EXISTS `scholarships` (
  `id` VARCHAR(36) NOT NULL,
  `name` VARCHAR(150) NOT NULL,
  `sponsor` VARCHAR(150) NOT NULL,
  `location` VARCHAR(60) NOT NULL,
  `deadline` CHAR(10) NOT NULL COMMENT 'YYYY-MM-DD',
  `slots` INT NULL DEFAULT NULL COMMENT 'NULL = unlimited',
  `description` TEXT NULL,
  `courses` LONGTEXT NOT NULL COMMENT 'JSON array of eligible courses; [] = all',
  `years` LONGTEXT NOT NULL COMMENT 'JSON array of eligible year levels; [] = all',
  `docs` LONGTEXT NOT NULL COMMENT 'JSON array of required document keys',
  `criteria` LONGTEXT NOT NULL COMMENT 'JSON array of scoring criteria objects',
  `createdAt` VARCHAR(40) NOT NULL,
  `closedEarly` TINYINT(1) NOT NULL DEFAULT 0,
  PRIMARY KEY (`id`),
  KEY `idx_scholarships_deadline` (`deadline`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- -----------------------------------------------------
-- 3. Applications
-- -----------------------------------------------------
CREATE TABLE IF NOT EXISTS `applications` (
  `id` VARCHAR(36) NOT NULL,
  `code` VARCHAR(32) NOT NULL,
  `userId` VARCHAR(36) NOT NULL,
  `scholarshipId` VARCHAR(36) NOT NULL,
  `name` VARCHAR(120) NOT NULL,
  `email` VARCHAR(191) NOT NULL,
  `school` VARCHAR(150) NOT NULL,
  `schoolType` VARCHAR(30) NOT NULL,
  `course` VARCHAR(100) NOT NULL,
  `year` VARCHAR(30) NOT NULL,
  `gwa` DOUBLE NOT NULL,
  `income` DOUBLE NOT NULL,
  `size` INT NOT NULL,
  `priorityGroups` LONGTEXT NOT NULL COMMENT 'JSON array of priority groups, e.g. ["pwd"]',
  `essay` TEXT NOT NULL,
  `essayScore` DOUBLE NULL DEFAULT NULL,
  `status` VARCHAR(30) NOT NULL DEFAULT 'Submitted',
  `decisionNote` VARCHAR(300) NOT NULL DEFAULT '',
  `createdAt` VARCHAR(40) NOT NULL,
  `decidedAt` VARCHAR(40) NULL DEFAULT NULL,
  PRIMARY KEY (`id`),
  UNIQUE KEY `uq_applications_code` (`code`),
  KEY `idx_applications_user` (`userId`),
  KEY `idx_applications_scholarship` (`scholarshipId`),
  KEY `idx_applications_status` (`status`),
  CONSTRAINT `fk_applications_user` FOREIGN KEY (`userId`) REFERENCES `users` (`id`) ON DELETE CASCADE,
  CONSTRAINT `fk_applications_scholarship` FOREIGN KEY (`scholarshipId`) REFERENCES `scholarships` (`id`) ON DELETE RESTRICT
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- -----------------------------------------------------
-- 4. Documents (uploaded files per application)
-- -----------------------------------------------------
CREATE TABLE IF NOT EXISTS `documents` (
  `applicationId` VARCHAR(36) NOT NULL,
  `docKey` VARCHAR(64) NOT NULL,
  `status` VARCHAR(20) NOT NULL DEFAULT 'Pending',
  `note` VARCHAR(300) NOT NULL DEFAULT '',
  `filename` VARCHAR(255) NULL DEFAULT NULL,
  `file` VARCHAR(255) NULL DEFAULT NULL,
  `rejections` INT NOT NULL DEFAULT 0,
  `sha256` CHAR(64) NULL DEFAULT NULL,
  `fileData` LONGBLOB NULL DEFAULT NULL,
  PRIMARY KEY (`applicationId`, `docKey`),
  KEY `idx_documents_sha256` (`sha256`),
  CONSTRAINT `fk_documents_application` FOREIGN KEY (`applicationId`) REFERENCES `applications` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- -----------------------------------------------------
-- 5. Counters (atomic application reference numbers)
-- -----------------------------------------------------
CREATE TABLE IF NOT EXISTS `counters` (
  `name` VARCHAR(64) NOT NULL,
  `value` INT NOT NULL DEFAULT 0,
  PRIMARY KEY (`name`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

INSERT IGNORE INTO `counters` (`name`, `value`) VALUES ('application', 0);

-- -----------------------------------------------------
-- 6. Sessions (SHA-256 hashed session tokens)
-- -----------------------------------------------------
CREATE TABLE IF NOT EXISTS `sessions` (
  `tokenHash` CHAR(64) NOT NULL,
  `userId` VARCHAR(36) NOT NULL,
  `expires` BIGINT NOT NULL,
  PRIMARY KEY (`tokenHash`),
  KEY `idx_sessions_user` (`userId`),
  KEY `idx_sessions_expires` (`expires`),
  CONSTRAINT `fk_sessions_user` FOREIGN KEY (`userId`) REFERENCES `users` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- -----------------------------------------------------
-- 7. Resets (6-digit OTP & verified reset tokens)
-- -----------------------------------------------------
CREATE TABLE IF NOT EXISTS `resets` (
  `userId` VARCHAR(36) NOT NULL,
  `otpHash` CHAR(64) NOT NULL,
  `resetTokenHash` CHAR(64) NULL DEFAULT NULL,
  `verified` TINYINT(1) NOT NULL DEFAULT 0,
  `attempts` INT NOT NULL DEFAULT 0,
  `expires` BIGINT NOT NULL,
  `createdAt` BIGINT NOT NULL,
  PRIMARY KEY (`userId`),
  UNIQUE KEY `uq_resets_token` (`resetTokenHash`),
  KEY `idx_resets_expires` (`expires`),
  CONSTRAINT `fk_resets_user` FOREIGN KEY (`userId`) REFERENCES `users` (`id`) ON DELETE CASCADE
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- -----------------------------------------------------
-- 8. Audit Log (tamper-evident SHA-256 hash chain)
-- -----------------------------------------------------
CREATE TABLE IF NOT EXISTS `audit` (
  `seq` INT NOT NULL,
  `at` VARCHAR(40) NOT NULL,
  `actor` VARCHAR(255) NOT NULL,
  `action` VARCHAR(80) NOT NULL,
  `target` VARCHAR(255) NOT NULL,
  `detail` VARCHAR(500) NOT NULL DEFAULT '',
  `prev` VARCHAR(64) NOT NULL,
  `hash` CHAR(64) NOT NULL,
  PRIMARY KEY (`seq`),
  KEY `idx_audit_action` (`action`)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

-- -----------------------------------------------------
-- 9. Default Batangas Province Scholarship Programs (2026–2027 Directory)
-- -----------------------------------------------------
INSERT IGNORE INTO `scholarships`
  (`id`, `name`, `sponsor`, `location`, `deadline`, `slots`, `description`, `courses`, `years`, `docs`, `criteria`, `createdAt`, `closedEarly`)
VALUES
  -- Section 1: Batangas Provincial & LGU Scholarships
  (
    '20000000-0000-4000-8000-000000000001',
    'Batangas Provincial Government Educational Assistance / Merit-Based Grants',
    'Provincial Government of Batangas (Provincial Scholarship Division)',
    'Batangas Province (All)',
    '2027-01-31',
    50,
    'Provincial financial assistance and merit-based grants for bona fide Batangueño students enrolled in recognized colleges or universities with no failing grades. Administered at the Provincial Scholarship Division, Batangas Provincial Capitol, Kumintang Ibaba, Batangas City (covers all cities and municipalities of Batangas Province).',
    '[]',
    '[]',
    '["report_card","enrollment","indigency_cert","school_id"]',
    '[{"key":"gwa","enabled":true,"weight":45,"min":3,"max":1},{"key":"income","enabled":false,"weight":0,"min":20000,"max":0},{"key":"priority","enabled":true,"weight":25,"min":null,"max":null},{"key":"essay","enabled":true,"weight":30,"min":null,"max":null}]',
    DATE_FORMAT(UTC_TIMESTAMP(), '%Y-%m-%dT%H:%i:%s.000Z'),
    0
  ),
  (
    '20000000-0000-4000-8000-000000000002',
    'Batangas City Government EBD Scholarship Program',
    'Batangas City Government (City Scholarship Office)',
    'Batangas City',
    '2027-01-15',
    40,
    'Semestral educational financial assistance funded by the Batangas City Government (first-come, first-served; 2nd Semester AY 2026–2027 Dec–Jan intake). For bona fide Batangas City residents (5+ years, registered voter parents) studying in public or private schools in Batangas City with GWA 2.5 or better. Office: Batangas City Hall, P. Burgos St., Batangas City.',
    '[]',
    '[]',
    '["report_card","enrollment","indigency_cert","school_id"]',
    '[{"key":"gwa","enabled":true,"weight":50,"min":2.5,"max":1},{"key":"income","enabled":false,"weight":0,"min":20000,"max":0},{"key":"priority","enabled":true,"weight":20,"min":null,"max":null},{"key":"essay","enabled":true,"weight":30,"min":null,"max":null}]',
    DATE_FORMAT(UTC_TIMESTAMP(), '%Y-%m-%dT%H:%i:%s.000Z'),
    0
  ),
  (
    '20000000-0000-4000-8000-000000000003',
    'San Juan "Iskolar ng Bayan: Batang Scholar" Program',
    'Municipality of San Juan, Batangas (Office of the Municipal Mayor)',
    'San Juan',
    '2027-01-20',
    30,
    'Municipal Student Financial Assistance Program (SFAP) providing cash grants and load assistance to college students residing in San Juan, Batangas enrolled within Batangas Province with passing grades. Office: San Juan Municipal Hall, San Juan, Batangas.',
    '[]',
    '[]',
    '["report_card","enrollment","indigency_cert","school_id"]',
    '[{"key":"gwa","enabled":true,"weight":45,"min":3,"max":1},{"key":"income","enabled":false,"weight":0,"min":20000,"max":0},{"key":"priority","enabled":true,"weight":25,"min":null,"max":null},{"key":"essay","enabled":true,"weight":30,"min":null,"max":null}]',
    DATE_FORMAT(UTC_TIMESTAMP(), '%Y-%m-%dT%H:%i:%s.000Z'),
    0
  ),
  (
    '20000000-0000-4000-8000-000000000004',
    'Batangas City & Municipal LGU Iskolar ng Bayan Grants',
    'Batangas Component Cities & Municipal LGUs (Mayor''s Office / MSWDO)',
    'Batangas Province (All)',
    '2027-01-25',
    60,
    'Semestral local educational assistance and Iskolar ng Bayan grants across Batangas cities and municipalities (Lipa City, Tanauan City, Santo Tomas City, Calaca City, Nasugbu, Lemery, Balayan, Rosario, Bauan, Mabini, Taal, Ibaan, Padre Garcia, Taysan, Lobo, and others) for bona fide residents with passing GWA (typically 2.5 or 85% minimum).',
    '[]',
    '[]',
    '["report_card","enrollment","indigency_cert","school_id"]',
    '[{"key":"gwa","enabled":true,"weight":45,"min":2.5,"max":1},{"key":"income","enabled":false,"weight":0,"min":20000,"max":0},{"key":"priority","enabled":true,"weight":25,"min":null,"max":null},{"key":"essay","enabled":true,"weight":30,"min":null,"max":null}]',
    DATE_FORMAT(UTC_TIMESTAMP(), '%Y-%m-%dT%H:%i:%s.000Z'),
    0
  ),

  -- Section 2: Major National Government Scholarships (Available Across Batangas)
  (
    '20000000-0000-4000-8000-000000000005',
    'Free Higher Education (RA 10931 / UniFAST) — BatStateU & CLB',
    'UniFAST / Batangas State University & Colegio ng Lungsod ng Batangas',
    'Batangas Province (All)',
    '2027-02-15',
    NULL,
    'Statutory 100% tuition and miscellaneous fee subsidy for Filipino undergraduates at all Batangas State University (BatStateU) campuses (Pablo Borbon, Alangilan, Lipa, Malvar, Nasugbu, Balayan, Lemery, Rosario, San Juan, Lobo, Mabini) and Colegio ng Lungsod ng Batangas (CLB). Processed during university enrollment.',
    '[]',
    '[]',
    '["report_card","enrollment","good_moral","birth_cert"]',
    '[{"key":"gwa","enabled":true,"weight":50,"min":3,"max":1},{"key":"income","enabled":false,"weight":0,"min":20000,"max":0},{"key":"priority","enabled":true,"weight":20,"min":null,"max":null},{"key":"essay","enabled":true,"weight":30,"min":null,"max":null}]',
    DATE_FORMAT(UTC_TIMESTAMP(), '%Y-%m-%dT%H:%i:%s.000Z'),
    0
  ),
  (
    '20000000-0000-4000-8000-000000000006',
    'CHED Tertiary Education Subsidy (TES) & Tulong Dunong Program (TDP)',
    'CHED Regional Office IV-A / UniFAST (Batangas HEIs)',
    'Batangas Province (All)',
    '2027-01-31',
    40,
    'Needs-based financial grants under UniFAST providing annual stipends (₱20,000/year at SUCs/LUCs or ₱27,000/year at private HEIs for TES, plus ₱10,000 extra for PWDs; semestral stipends under TDP). Applied through any CHED-recognized HEI in Batangas for 2nd Semester slot replacements/intakes.',
    '[]',
    '[]',
    '["enrollment","income_cert","indigency_cert","school_id","birth_cert"]',
    '[{"key":"gwa","enabled":false,"weight":0,"min":3,"max":1},{"key":"income","enabled":true,"weight":45,"min":20000,"max":0},{"key":"priority","enabled":true,"weight":30,"min":null,"max":null},{"key":"essay","enabled":true,"weight":25,"min":null,"max":null}]',
    DATE_FORMAT(UTC_TIMESTAMP(), '%Y-%m-%dT%H:%i:%s.000Z'),
    0
  ),
  (
    '20000000-0000-4000-8000-000000000007',
    'DSWD Educational Assistance (AICS) — SWAD Batangas',
    'DSWD Field Office IV-A (SWAD Office Batangas)',
    'Batangas Province (All)',
    '2027-06-30',
    50,
    'Year-round cash educational aid under Assistance to Individuals in Crisis Situation (AICS) for indigent or low-income students residing in Batangas facing financial crisis. Administered at DSWD SWAD Office Batangas, Kumintang Ibaba, Batangas City and satellite payout venues across Batangas.',
    '[]',
    '[]',
    '["enrollment","income_cert","indigency_cert","school_id"]',
    '[{"key":"gwa","enabled":false,"weight":0,"min":3,"max":1},{"key":"income","enabled":true,"weight":50,"min":15000,"max":0},{"key":"priority","enabled":true,"weight":25,"min":null,"max":null},{"key":"essay","enabled":true,"weight":25,"min":null,"max":null}]',
    DATE_FORMAT(UTC_TIMESTAMP(), '%Y-%m-%dT%H:%i:%s.000Z'),
    0
  ),
  (
    '20000000-0000-4000-8000-000000000008',
    'DOST-SEI Junior Level Science Scholarship (JLSS) — PSTO-Batangas',
    'DOST-SEI / PSTO-Batangas (Kumintang Ilaya, Batangas City)',
    'Batangas Province (All)',
    '2027-05-31',
    15,
    'Science and technology scholarship for regular 2nd-year college students entering their 3rd year in priority STEM degrees (GWA at least 83% with no failing grades). Coordinated via jlss.science-scholarships.ph and DOST PSTO-Batangas, Kumintang Ilaya, Batangas City (2027 call opens April–May 2027).',
    '["BS Computer Science","BS Information Technology","BS Civil Engineering","BS Electronics Engineering","BS Mechanical Engineering","BS Electrical Engineering","BS Biology","BS Chemistry","BS Physics","BS Applied Mathematics","BS Statistics","BS Agriculture","BS Education"]',
    '["2nd year","3rd year"]',
    '["report_card","income_cert","good_moral","birth_cert"]',
    '[{"key":"gwa","enabled":true,"weight":40,"min":2.25,"max":1},{"key":"income","enabled":true,"weight":25,"min":20000,"max":0},{"key":"priority","enabled":true,"weight":15,"min":null,"max":null},{"key":"essay","enabled":true,"weight":20,"min":null,"max":null}]',
    DATE_FORMAT(UTC_TIMESTAMP(), '%Y-%m-%dT%H:%i:%s.000Z'),
    0
  ),
  (
    '20000000-0000-4000-8000-000000000009',
    'Bagong Pilipinas Merit Scholarship Program (BPMSP) — Batangas',
    'CHED Regional Office IV-A (bpms.ched.gov.ph)',
    'Batangas Province (All)',
    '2027-07-31',
    15,
    'CHED merit scholarship for incoming 1st-year Filipino college students enrolling in priority programs at Batangas public and private HEIs (combined annual household income ≤ ₱2,000,000; meets Top Five/merit requirements; return service applies). Upcoming AY 2027–2028 intake in mid-2027.',
    '["BS Computer Science","BS Information Technology","BS Civil Engineering","BS Electronics Engineering","BS Mechanical Engineering","BS Electrical Engineering","BS Biology","BS Chemistry","BS Physics","BS Applied Mathematics","BS Statistics","BS Nursing","BS Agriculture","BS Education","BS Accountancy"]',
    '["1st year"]',
    '["report_card","income_cert","enrollment","birth_cert"]',
    '[{"key":"gwa","enabled":true,"weight":50,"min":2,"max":1},{"key":"income","enabled":true,"weight":20,"min":35000,"max":0},{"key":"priority","enabled":true,"weight":15,"min":null,"max":null},{"key":"essay","enabled":true,"weight":15,"min":null,"max":null}]',
    DATE_FORMAT(UTC_TIMESTAMP(), '%Y-%m-%dT%H:%i:%s.000Z'),
    0
  ),

  -- Section 3: Major Private & Corporate Foundation Scholarships (Available in Batangas)
  (
    '20000000-0000-4000-8000-000000000010',
    'SM Foundation College Scholarship (Batangas)',
    'SM Foundation, Inc. (SM City Batangas / Lipa / Lemery)',
    'Batangas Province (All)',
    '2027-01-31',
    15,
    'Full tuition coverage, monthly allowance, and semestral break part-time jobs at partner Batangas schools (BatStateU and Colegio ng Lungsod ng Batangas). Open January 1–31, 2027 for Grade 12 graduates (92%+ GWA, combined household income ≤ ₱250,000/year) in Accountancy, Business, Engineering, IT/CS, or Education.',
    '["BS Computer Science","BS Information Technology","BS Civil Engineering","BS Electronics Engineering","BS Mechanical Engineering","BS Electrical Engineering","BS Accountancy","BS Business Administration","BS Education"]',
    '["1st year"]',
    '["report_card","income_cert","indigency_cert","birth_cert"]',
    '[{"key":"gwa","enabled":true,"weight":40,"min":1.75,"max":1},{"key":"income","enabled":true,"weight":35,"min":20833,"max":0},{"key":"priority","enabled":true,"weight":10,"min":null,"max":null},{"key":"essay","enabled":true,"weight":15,"min":null,"max":null}]',
    DATE_FORMAT(UTC_TIMESTAMP(), '%Y-%m-%dT%H:%i:%s.000Z'),
    0
  ),
  (
    '20000000-0000-4000-8000-000000000011',
    'Security Bank, BDO & Jollibee Group Foundation Scholarships (Batangas)',
    'Security Bank, BDO & Jollibee Group Foundations (Partner HEIs)',
    'Batangas Province (All)',
    '2027-02-28',
    20,
    'Partner-administered scholarships supporting college and tech-voc students from underprivileged families across Batangas with minimum 85% GWA and no failing grades. Administered directly through designated partner colleges, universities, and TESDA training centers in Batangas per semester.',
    '[]',
    '[]',
    '["report_card","enrollment","income_cert","indigency_cert","birth_cert"]',
    '[{"key":"gwa","enabled":true,"weight":35,"min":2.25,"max":1},{"key":"income","enabled":true,"weight":35,"min":20000,"max":0},{"key":"priority","enabled":true,"weight":15,"min":null,"max":null},{"key":"essay","enabled":true,"weight":15,"min":null,"max":null}]',
    DATE_FORMAT(UTC_TIMESTAMP(), '%Y-%m-%dT%H:%i:%s.000Z'),
    0
  ),

  -- Closed AY 2026–2027 Batangas Scholarships (Next Intake Opens in 2027; Admins can update deadlines to reopen)
  (
    '20000000-0000-4000-8000-000000000012',
    'CHED Merit Scholarship Program (CMSP) — Batangas HEIs',
    'CHED Regional Office IV-A (CALABARZON)',
    'Batangas Province (All)',
    '2026-07-31',
    20,
    'Competitive merit scholarship providing up to ₱120,000/year (Full Merit, 96%+ GWA) or ₱60,000/year (Half Merit, 93%+ GWA) for incoming 1st-year students in priority courses at Batangas HEIs (combined annual income ≤ ₱500,000). Closed for AY 2026–2027; next intake expected June–July 2027.',
    '["BS Computer Science","BS Information Technology","BS Civil Engineering","BS Electronics Engineering","BS Mechanical Engineering","BS Electrical Engineering","BS Biology","BS Chemistry","BS Physics","BS Applied Mathematics","BS Statistics","BS Nursing","BS Agriculture","BS Education","BS Accountancy"]',
    '["1st year"]',
    '["report_card","income_cert","birth_cert"]',
    '[{"key":"gwa","enabled":true,"weight":50,"min":1.75,"max":1},{"key":"income","enabled":true,"weight":25,"min":20000,"max":0},{"key":"priority","enabled":true,"weight":10,"min":null,"max":null},{"key":"essay","enabled":true,"weight":15,"min":null,"max":null}]',
    DATE_FORMAT(UTC_TIMESTAMP(), '%Y-%m-%dT%H:%i:%s.000Z'),
    0
  ),
  (
    '20000000-0000-4000-8000-000000000013',
    'DOST-SEI Undergraduate S&T Scholarship — PSTO-Batangas',
    'DOST-CALABARZON / PSTO-Batangas (Kumintang Ilaya, Batangas City)',
    'Batangas Province (All)',
    '2026-09-17',
    20,
    'Premier S&T scholarship covering tuition subsidy, monthly living allowance, book, clothing, and transportation allowances (testing centers in Batangas City / Lipa City). Closed for the 2027 cycle (Sep 17, 2026); next cycle for AY 2028–2029 opens around August–September 2027.',
    '["BS Computer Science","BS Information Technology","BS Civil Engineering","BS Electronics Engineering","BS Mechanical Engineering","BS Electrical Engineering","BS Biology","BS Chemistry","BS Physics","BS Applied Mathematics","BS Statistics","BS Agriculture"]',
    '["1st year"]',
    '["report_card","income_cert","indigency_cert","good_moral","birth_cert"]',
    '[{"key":"gwa","enabled":true,"weight":40,"min":2,"max":1},{"key":"income","enabled":true,"weight":30,"min":20000,"max":0},{"key":"priority","enabled":true,"weight":15,"min":null,"max":null},{"key":"essay","enabled":true,"weight":15,"min":null,"max":null}]',
    DATE_FORMAT(UTC_TIMESTAMP(), '%Y-%m-%dT%H:%i:%s.000Z'),
    0
  ),
  (
    '20000000-0000-4000-8000-000000000014',
    'OWWA Scholarships (EDSP, ODSP & CMWSP) — Batangas Help Desk',
    'OWWA Regional Welfare Office IV-A / Batangas Help Desk',
    'Batangas Province (All)',
    '2026-09-27',
    20,
    'Financial grants for dependents of active OFWs—EDSP & CMWSP (merit-based, up to ₱60,000/year) and ODSP (needs-based, ₱20,000/year). Closed for AY 2026–2027 (Sep 17–27, 2026); next intake for AY 2027–2028 expected around September 2027.',
    '[]',
    '[]',
    '["report_card","income_cert","birth_cert"]',
    '[{"key":"gwa","enabled":true,"weight":40,"min":2.5,"max":1},{"key":"income","enabled":true,"weight":30,"min":20000,"max":0},{"key":"priority","enabled":true,"weight":15,"min":null,"max":null},{"key":"essay","enabled":true,"weight":15,"min":null,"max":null}]',
    DATE_FORMAT(UTC_TIMESTAMP(), '%Y-%m-%dT%H:%i:%s.000Z'),
    0
  ),
  (
    '20000000-0000-4000-8000-000000000015',
    'Iskolar ng LANDBANK Program (BatStateU Partner)',
    'LANDBANK / Batangas State University Scholarship Office',
    'Batangas Province (All)',
    '2026-08-31',
    10,
    'Full college scholarship with monthly stipend, book, and uniform allowance for incoming 1st-year dependents of farmers, fishers, and ARBs at partner Batangas SUCs (BatStateU; 90%+ GWA, annual family income ≤ ₱300,000). Closed for AY 2026–2027; next intake opens around July 2027.',
    '[]',
    '["1st year"]',
    '["report_card","income_cert","indigency_cert","good_moral","birth_cert"]',
    '[{"key":"gwa","enabled":true,"weight":35,"min":1.75,"max":1},{"key":"income","enabled":true,"weight":35,"min":15000,"max":0},{"key":"priority","enabled":true,"weight":15,"min":null,"max":null},{"key":"essay","enabled":true,"weight":15,"min":null,"max":null}]',
    DATE_FORMAT(UTC_TIMESTAMP(), '%Y-%m-%dT%H:%i:%s.000Z'),
    0
  ),
  (
    '20000000-0000-4000-8000-000000000016',
    'Megaworld Foundation Scholarship (LPU-Batangas Partner)',
    'Megaworld Foundation / LPU-Batangas Scholarship Office',
    'Batangas City',
    '2026-09-01',
    10,
    'Full tuition subsidy, allowances, and career opportunities for incoming 1st–3rd year students with 85%+ GWA (no grade below 80%) and financial need at partner Batangas universities (Lyceum of the Philippines University – Batangas). Closed Sep 1, 2026; next intake opens around August 2027.',
    '[]',
    '["1st year","2nd year","3rd year"]',
    '["report_card","enrollment","income_cert","indigency_cert"]',
    '[{"key":"gwa","enabled":true,"weight":40,"min":2.25,"max":1},{"key":"income","enabled":true,"weight":30,"min":20000,"max":0},{"key":"priority","enabled":true,"weight":15,"min":null,"max":null},{"key":"essay","enabled":true,"weight":15,"min":null,"max":null}]',
    DATE_FORMAT(UTC_TIMESTAMP(), '%Y-%m-%dT%H:%i:%s.000Z'),
    0
  ),
  (
    '20000000-0000-4000-8000-000000000017',
    'Ayala Foundation U-Go Scholar Grant (Batangas Public HEIs)',
    'Ayala Foundation (BatStateU & Public HEIs in Batangas)',
    'Batangas Province (All)',
    '2026-06-06',
    12,
    'Annual financial grant supporting underprivileged young women enrolled in Batangas State University and other public HEIs (1st–3rd year, or 4th year in 5-year programs; 85%+ GWA; annual household income ≤ ₱400,000). Closed June 6, 2026; next intake expected May–June 2027.',
    '[]',
    '["1st year","2nd year","3rd year","4th year"]',
    '["report_card","enrollment","income_cert","indigency_cert"]',
    '[{"key":"gwa","enabled":true,"weight":35,"min":2.25,"max":1},{"key":"income","enabled":true,"weight":35,"min":20000,"max":0},{"key":"priority","enabled":true,"weight":15,"min":null,"max":null},{"key":"essay","enabled":true,"weight":15,"min":null,"max":null}]',
    DATE_FORMAT(UTC_TIMESTAMP(), '%Y-%m-%dT%H:%i:%s.000Z'),
    0
  ),
  (
    '20000000-0000-4000-8000-000000000018',
    'Gokongwei Brothers Foundation (GBF) STEM & TeachSTEM (Batangas)',
    'Gokongwei Brothers Foundation',
    'Batangas Province (All)',
    '2026-09-30',
    12,
    'Financial grant (₱80,000–₱120,000/year), leadership training, and internship pathways for Batangas residents enrolled in priority STEM or STEM-Education degrees (85%/2.0 GWA, no failed/dropped grades, financial need). Closed for AY 2026–2027; next intake expected April–May 2027.',
    '["BS Computer Science","BS Information Technology","BS Civil Engineering","BS Electronics Engineering","BS Mechanical Engineering","BS Electrical Engineering","BS Biology","BS Chemistry","BS Physics","BS Applied Mathematics","BS Statistics","BS Agriculture","BS Education"]',
    '[]',
    '["report_card","enrollment","income_cert","good_moral"]',
    '[{"key":"gwa","enabled":true,"weight":40,"min":2,"max":1},{"key":"income","enabled":true,"weight":30,"min":20000,"max":0},{"key":"priority","enabled":true,"weight":15,"min":null,"max":null},{"key":"essay","enabled":true,"weight":15,"min":null,"max":null}]',
    DATE_FORMAT(UTC_TIMESTAMP(), '%Y-%m-%dT%H:%i:%s.000Z'),
    0
  ),
  (
    '20000000-0000-4000-8000-000000000019',
    'Aboitiz Future Leaders Scholarship (BatStateU Partner)',
    'Aboitiz Foundation / Batangas Partner Universities',
    'Batangas Province (All)',
    '2026-06-30',
    10,
    'Merit and leadership scholarship covering full tuition, ₱10,000 monthly stipend, board incentives, and 400-hour internship for incoming 2nd-year college students at partner universities in Batangas (including BatStateU; 88%+ GWA, no dropped/failed subjects). Closed June 30, 2026; next intake June 2027.',
    '[]',
    '["2nd year"]',
    '["report_card","enrollment","good_moral","school_id"]',
    '[{"key":"gwa","enabled":true,"weight":50,"min":2,"max":1},{"key":"income","enabled":false,"weight":0,"min":20000,"max":0},{"key":"priority","enabled":true,"weight":20,"min":null,"max":null},{"key":"essay","enabled":true,"weight":30,"min":null,"max":null}]',
    DATE_FORMAT(UTC_TIMESTAMP(), '%Y-%m-%dT%H:%i:%s.000Z'),
    0
  ),
  (
    '20000000-0000-4000-8000-000000000020',
    'Metrobank Foundation Scholarship (Batangas Partner HEIs)',
    'Metrobank Foundation, Inc.',
    'Batangas Province (All)',
    '2026-08-15',
    10,
    'Full tuition, monthly stipend, book allowance, and mentoring for academically strong incoming 1st or 2nd-year students (90%+ GWA, annual family income ≤ ₱500,000) at partner universities in Batangas. Closed August 15, 2026; next intake expected mid-2027.',
    '[]',
    '["1st year","2nd year"]',
    '["report_card","income_cert","birth_cert"]',
    '[{"key":"gwa","enabled":true,"weight":45,"min":1.75,"max":1},{"key":"income","enabled":true,"weight":30,"min":20000,"max":0},{"key":"priority","enabled":true,"weight":10,"min":null,"max":null},{"key":"essay","enabled":true,"weight":15,"min":null,"max":null}]',
    DATE_FORMAT(UTC_TIMESTAMP(), '%Y-%m-%dT%H:%i:%s.000Z'),
    0
  );
