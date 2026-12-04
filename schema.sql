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