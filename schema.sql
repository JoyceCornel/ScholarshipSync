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
-- 9. Default Scholarship Programs (idempotent seed)
-- -----------------------------------------------------
INSERT IGNORE INTO `scholarships`
  (`id`, `name`, `sponsor`, `location`, `deadline`, `slots`, `description`, `courses`, `years`, `docs`, `criteria`, `createdAt`, `closedEarly`)
VALUES
  (
    '10000000-0000-4000-8000-000000000001',
    'DOST-SEI RA 7687 S&T Undergraduate Scholarship',
    'DOST Science Education Institute (SEI)',
    'Nationwide',
    DATE_FORMAT(DATE_ADD(CURDATE(), INTERVAL 45 DAY), '%Y-%m-%d'),
    10,
    'Need-based S&T scholarship under RA 7687 for talented Filipino students from economically disadvantaged families pursuing priority science, engineering, and technology degrees. Covers tuition subsidy, ₱8,000 monthly stipend, and book allowance with post-graduation service in the Philippines.',
    '["BS Computer Science","BS Information Technology","BS Civil Engineering","BS Electronics Engineering","BS Mechanical Engineering","BS Electrical Engineering","BS Biology","BS Chemistry","BS Physics","BS Applied Mathematics","BS Statistics","BS Agriculture"]',
    '["1st year"]',
    '["report_card","income_cert","indigency_cert","good_moral","birth_cert"]',
    '[{"key":"gwa","enabled":true,"weight":35,"min":3,"max":1},{"key":"income","enabled":true,"weight":35,"min":20000,"max":0},{"key":"priority","enabled":true,"weight":15,"min":null,"max":null},{"key":"essay","enabled":true,"weight":15,"min":null,"max":null}]',
    DATE_FORMAT(UTC_TIMESTAMP(), '%Y-%m-%dT%H:%i:%s.000Z'),
    0
  ),
  (
    '10000000-0000-4000-8000-000000000002',
    'DOST-SEI Merit Scholarship Program',
    'DOST Science Education Institute (SEI)',
    'Nationwide',
    DATE_FORMAT(DATE_ADD(CURDATE(), INTERVAL 45 DAY), '%Y-%m-%d'),
    8,
    'Merit-based undergraduate scholarship for students demonstrating high aptitude in science and mathematics regardless of socioeconomic status. Includes tuition assistance, monthly living allowance, and thesis grant.',
    '["BS Computer Science","BS Information Technology","BS Civil Engineering","BS Electronics Engineering","BS Mechanical Engineering","BS Electrical Engineering","BS Biology","BS Chemistry","BS Physics","BS Applied Mathematics","BS Statistics","BS Agriculture"]',
    '["1st year"]',
    '["report_card","enrollment","good_moral","birth_cert"]',
    '[{"key":"gwa","enabled":true,"weight":60,"min":3,"max":1},{"key":"income","enabled":false,"weight":0,"min":20000,"max":0},{"key":"priority","enabled":true,"weight":10,"min":null,"max":null},{"key":"essay","enabled":true,"weight":30,"min":null,"max":null}]',
    DATE_FORMAT(UTC_TIMESTAMP(), '%Y-%m-%dT%H:%i:%s.000Z'),
    0
  ),
  (
    '10000000-0000-4000-8000-000000000003',
    'RA 10612 Junior Level Science Scholarship (JLSS)',
    'DOST-SEI & DepEd Partnership',
    'Nationwide',
    DATE_FORMAT(DATE_ADD(CURDATE(), INTERVAL 65 DAY), '%Y-%m-%d'),
    6,
    'Junior-level S&T scholarship for regular 3rd-year college students in priority STEM courses who commit to teach Science, Technology, Engineering, or Mathematics in secondary schools after graduation.',
    '["BS Computer Science","BS Information Technology","BS Civil Engineering","BS Electronics Engineering","BS Mechanical Engineering","BS Electrical Engineering","BS Biology","BS Chemistry","BS Physics","BS Applied Mathematics","BS Statistics","BS Agriculture","BS Education"]',
    '["3rd year"]',
    '["report_card","enrollment","income_cert","good_moral"]',
    '[{"key":"gwa","enabled":true,"weight":40,"min":3,"max":1},{"key":"income","enabled":true,"weight":25,"min":20000,"max":0},{"key":"priority","enabled":true,"weight":15,"min":null,"max":null},{"key":"essay","enabled":true,"weight":20,"min":null,"max":null}]',
    DATE_FORMAT(UTC_TIMESTAMP(), '%Y-%m-%dT%H:%i:%s.000Z'),
    0
  ),
  (
    '10000000-0000-4000-8000-000000000004',
    'Future Builders Scholarship',
    'Builders Foundation',
    'Nationwide',
    DATE_FORMAT(DATE_ADD(CURDATE(), INTERVAL 30 DAY), '%Y-%m-%d'),
    6,
    'Supports tech and engineering students with strong grades and financial need.',
    '["BS Computer Science","BS Information Technology","BS Civil Engineering"]',
    '[]',
    '["report_card","income_cert","enrollment"]',
    '[{"key":"gwa","enabled":true,"weight":40,"min":3,"max":1},{"key":"income","enabled":true,"weight":30,"min":20000,"max":0},{"key":"priority","enabled":true,"weight":15,"min":null,"max":null},{"key":"essay","enabled":true,"weight":15,"min":null,"max":null}]',
    DATE_FORMAT(UTC_TIMESTAMP(), '%Y-%m-%dT%H:%i:%s.000Z'),
    0
  ),
  (
    '10000000-0000-4000-8000-000000000005',
    'Community Health Grant',
    'Provincial Health Office',
    'Calabarzon',
    DATE_FORMAT(DATE_ADD(CURDATE(), INTERVAL 55 DAY), '%Y-%m-%d'),
    4,
    'Tuition support for nursing students who will serve their communities.',
    '["BS Nursing"]',
    '["2nd year","3rd year","4th year"]',
    '["report_card","income_cert","school_id"]',
    '[{"key":"gwa","enabled":true,"weight":40,"min":3,"max":1},{"key":"income","enabled":true,"weight":30,"min":20000,"max":0},{"key":"priority","enabled":true,"weight":15,"min":null,"max":null},{"key":"essay","enabled":true,"weight":15,"min":null,"max":null}]',
    DATE_FORMAT(UTC_TIMESTAMP(), '%Y-%m-%dT%H:%i:%s.000Z'),
    0
  ),
  (
    '10000000-0000-4000-8000-000000000006',
    'First Generation Scholars Fund',
    'Open Doors PH',
    'Nationwide',
    DATE_FORMAT(DATE_ADD(CURDATE(), INTERVAL 120 DAY), '%Y-%m-%d'),
    8,
    'For first-generation college students from any course, with emphasis on need and personal story.',
    '[]',
    '["1st year","2nd year"]',
    '["income_cert","enrollment"]',
    '[{"key":"gwa","enabled":false,"weight":0,"min":3,"max":1},{"key":"income","enabled":true,"weight":40,"min":20000,"max":0},{"key":"priority","enabled":true,"weight":30,"min":null,"max":null},{"key":"essay","enabled":true,"weight":30,"min":null,"max":null}]',
    DATE_FORMAT(UTC_TIMESTAMP(), '%Y-%m-%dT%H:%i:%s.000Z'),
    0
  );
