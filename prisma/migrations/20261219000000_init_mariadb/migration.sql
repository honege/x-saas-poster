-- CreateTable
CREATE TABLE `User` (
    `id` VARCHAR(191) NOT NULL,
    `name` VARCHAR(255) NULL,
    `email` VARCHAR(191) NULL,
    `password` TEXT NULL,
    `emailVerified` DATETIME(3) NULL,
    `image` TEXT NULL,
    `stripeCustomerId` VARCHAR(191) NULL,
    `stripeSubscriptionId` VARCHAR(191) NULL,
    `stripePriceId` VARCHAR(191) NULL,
    `stripeCurrentPeriodEnd` DATETIME(3) NULL,
    `subscriptionTier` VARCHAR(64) NOT NULL DEFAULT 'FREE',
    `globalTwitterApisApiKey` TEXT NULL,
    `globalTwitterApiIoApiKey` TEXT NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updatedAt` DATETIME(3) NOT NULL,

    UNIQUE INDEX `User_email_key`(`email`),
    UNIQUE INDEX `User_stripeCustomerId_key`(`stripeCustomerId`),
    UNIQUE INDEX `User_stripeSubscriptionId_key`(`stripeSubscriptionId`),
    PRIMARY KEY (`id`)
) ENGINE=InnoDB ROW_FORMAT=DYNAMIC DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `Account` (
    `id` VARCHAR(191) NOT NULL,
    `userId` VARCHAR(191) NOT NULL,
    `type` VARCHAR(191) NOT NULL,
    `provider` VARCHAR(191) NOT NULL,
    `providerAccountId` VARCHAR(191) NOT NULL,
    `refresh_token` TEXT NULL,
    `access_token` TEXT NULL,
    `expires_at` INTEGER NULL,
    `token_type` VARCHAR(191) NULL,
    `scope` TEXT NULL,
    `id_token` TEXT NULL,
    `session_state` TEXT NULL,

    INDEX `Account_userId_idx`(`userId`),
    UNIQUE INDEX `Account_provider_providerAccountId_key`(`provider`, `providerAccountId`),
    PRIMARY KEY (`id`)
) ENGINE=InnoDB ROW_FORMAT=DYNAMIC DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `Session` (
    `id` VARCHAR(191) NOT NULL,
    `sessionToken` VARCHAR(191) NOT NULL,
    `userId` VARCHAR(191) NOT NULL,
    `expires` DATETIME(3) NOT NULL,

    UNIQUE INDEX `Session_sessionToken_key`(`sessionToken`),
    INDEX `Session_userId_idx`(`userId`),
    PRIMARY KEY (`id`)
) ENGINE=InnoDB ROW_FORMAT=DYNAMIC DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `VerificationToken` (
    `identifier` VARCHAR(191) NOT NULL,
    `token` VARCHAR(191) NOT NULL,
    `expires` DATETIME(3) NOT NULL,

    UNIQUE INDEX `VerificationToken_token_key`(`token`),
    UNIQUE INDEX `VerificationToken_identifier_token_key`(`identifier`, `token`)
) ENGINE=InnoDB ROW_FORMAT=DYNAMIC DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `XAccount` (
    `id` VARCHAR(191) NOT NULL,
    `userId` VARCHAR(191) NOT NULL,
    `handle` VARCHAR(191) NOT NULL,
    `apiKey` TEXT NULL,
    `apiSecret` TEXT NULL,
    `accessToken` TEXT NULL,
    `accessSecret` TEXT NULL,
    `proxyUrl` TEXT NULL,
    `isActive` BOOLEAN NOT NULL DEFAULT false,
    `postIntervalMin` INTEGER NOT NULL DEFAULT 60,
    `postIntervalMax` INTEGER NOT NULL DEFAULT 120,
    `scheduleSlots` LONGTEXT NULL,
    `autoReplyEnabled` BOOLEAN NOT NULL DEFAULT false,
    `replyThreshold` INTEGER NOT NULL DEFAULT 1000,
    `replyTemplate` TEXT NULL,
    `selfReplyMode` VARCHAR(64) NOT NULL DEFAULT 'NOTIFY_ONLY',
    `replyMediaUrl` TEXT NULL,
    `qrtCommentMode` VARCHAR(64) NOT NULL DEFAULT 'AI',
    `qrtPostOrder` VARCHAR(64) NOT NULL DEFAULT 'RANDOM',
    `dailyApiLimit` INTEGER NOT NULL DEFAULT 45,
    `dailyPostCount` INTEGER NOT NULL DEFAULT 0,
    `lastPostDate` VARCHAR(32) NULL,
    `postStartHour` INTEGER NOT NULL DEFAULT 9,
    `postEndHour` INTEGER NOT NULL DEFAULT 23,
    `normalPostEnabled` BOOLEAN NOT NULL DEFAULT false,
    `normalPostOrder` VARCHAR(64) NOT NULL DEFAULT 'SEQUENTIAL',
    `normalPostInterval` INTEGER NOT NULL DEFAULT 60,
    `normalPostFluctuation` INTEGER NOT NULL DEFAULT 15,
    `autoCleanupHours` INTEGER NOT NULL DEFAULT 0,
    `normalPostReplyDelay` INTEGER NOT NULL DEFAULT 5,
    `lineNotifyToken` TEXT NULL,
    `postingApiProvider` VARCHAR(64) NOT NULL DEFAULT 'OFFICIAL',
    `twitterApisApiKey` TEXT NULL,
    `twitterApiIoApiKey` TEXT NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updatedAt` DATETIME(3) NOT NULL,

    INDEX `XAccount_userId_idx`(`userId`),
    INDEX `XAccount_isActive_normalPostEnabled_idx`(`isActive`, `normalPostEnabled`),
    INDEX `XAccount_isActive_autoReplyEnabled_idx`(`isActive`, `autoReplyEnabled`),
    PRIMARY KEY (`id`)
) ENGINE=InnoDB ROW_FORMAT=DYNAMIC DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `PostJob` (
    `id` VARCHAR(191) NOT NULL,
    `xAccountId` VARCHAR(191) NOT NULL,
    `jobType` ENUM('NORMAL_POST', 'NORMAL_REPLY', 'QUOTE_POST', 'BUZZ_REPLY', 'VIDEO_POST') NOT NULL,
    `status` ENUM('PENDING', 'PROCESSING', 'COMPLETED', 'FAILED', 'SKIPPED') NOT NULL DEFAULT 'PENDING',
    `scheduledAt` DATETIME(3) NOT NULL,
    `publishedAt` DATETIME(3) NULL,
    `idempotencyKey` VARCHAR(191) NOT NULL,
    `workerId` VARCHAR(191) NULL,
    `lockedAt` DATETIME(3) NULL,
    `attemptCount` INTEGER NOT NULL DEFAULT 0,
    `maxAttempts` INTEGER NOT NULL DEFAULT 3,
    `nextRetryAt` DATETIME(3) NULL,
    `errorCode` VARCHAR(191) NULL,
    `errorMessage` TEXT NULL,
    `publishedTweetId` VARCHAR(64) NULL,
    `sourceStockId` VARCHAR(191) NULL,
    `parentJobId` VARCHAR(191) NULL,
    `payload` JSON NOT NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updatedAt` DATETIME(3) NOT NULL,

    UNIQUE INDEX `PostJob_idempotencyKey_key`(`idempotencyKey`),
    INDEX `PostJob_status_scheduledAt_idx`(`status`, `scheduledAt`),
    INDEX `PostJob_status_lockedAt_idx`(`status`, `lockedAt`),
    INDEX `PostJob_xAccountId_status_idx`(`xAccountId`, `status`),
    INDEX `PostJob_xAccountId_publishedTweetId_idx`(`xAccountId`, `publishedTweetId`),
    PRIMARY KEY (`id`)
) ENGINE=InnoDB ROW_FORMAT=DYNAMIC DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `NormalPostStock` (
    `id` VARCHAR(191) NOT NULL,
    `xAccountId` VARCHAR(191) NOT NULL,
    `content` TEXT NOT NULL,
    `mediaUrls` TEXT NULL,
    `replyContent` TEXT NULL,
    `replyMediaUrls` TEXT NULL,
    `isPosted` BOOLEAN NOT NULL DEFAULT false,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    INDEX `NormalPostStock_xAccountId_isPosted_createdAt_idx`(`xAccountId`, `isPosted`, `createdAt`),
    PRIMARY KEY (`id`)
) ENGINE=InnoDB ROW_FORMAT=DYNAMIC DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `CommentStock` (
    `id` VARCHAR(191) NOT NULL,
    `xAccountId` VARCHAR(191) NOT NULL,
    `content` TEXT NOT NULL,
    `isActive` BOOLEAN NOT NULL DEFAULT true,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    INDEX `CommentStock_xAccountId_isActive_idx`(`xAccountId`, `isActive`),
    PRIMARY KEY (`id`)
) ENGINE=InnoDB ROW_FORMAT=DYNAMIC DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `TargetAccount` (
    `id` VARCHAR(191) NOT NULL,
    `xAccountId` VARCHAR(191) NOT NULL,
    `handle` VARCHAR(191) NOT NULL,
    `xUserId` VARCHAR(64) NULL,
    `minLikesFilter` INTEGER NOT NULL DEFAULT 0,
    `isActive` BOOLEAN NOT NULL DEFAULT true,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),
    `updatedAt` DATETIME(3) NOT NULL,

    INDEX `TargetAccount_xAccountId_isActive_idx`(`xAccountId`, `isActive`),
    PRIMARY KEY (`id`)
) ENGINE=InnoDB ROW_FORMAT=DYNAMIC DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `PostLog` (
    `id` VARCHAR(191) NOT NULL,
    `xAccountId` VARCHAR(191) NOT NULL,
    `postType` VARCHAR(64) NOT NULL,
    `targetHandle` VARCHAR(191) NULL,
    `originalPostId` VARCHAR(64) NULL,
    `newPostId` VARCHAR(64) NULL,
    `status` VARCHAR(64) NOT NULL,
    `apiProvider` VARCHAR(64) NULL DEFAULT 'OFFICIAL',
    `apiCostUsd` DOUBLE NULL,
    `replyPosted` BOOLEAN NOT NULL DEFAULT false,
    `replyContent` TEXT NULL,
    `replyMediaUrls` TEXT NULL,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    INDEX `PostLog_xAccountId_createdAt_idx`(`xAccountId`, `createdAt`),
    INDEX `PostLog_postType_status_replyPosted_xAccountId_idx`(`postType`, `status`, `replyPosted`, `xAccountId`),
    PRIMARY KEY (`id`)
) ENGINE=InnoDB ROW_FORMAT=DYNAMIC DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- CreateTable
CREATE TABLE `TargetTweetStock` (
    `id` VARCHAR(191) NOT NULL,
    `xAccountId` VARCHAR(191) NOT NULL,
    `targetHandle` VARCHAR(191) NOT NULL,
    `tweetId` VARCHAR(64) NOT NULL,
    `text` TEXT NOT NULL,
    `isQuoted` BOOLEAN NOT NULL DEFAULT false,
    `createdAt` DATETIME(3) NOT NULL DEFAULT CURRENT_TIMESTAMP(3),

    INDEX `TargetTweetStock_xAccountId_isQuoted_idx`(`xAccountId`, `isQuoted`),
    PRIMARY KEY (`id`)
) ENGINE=InnoDB ROW_FORMAT=DYNAMIC DEFAULT CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci;

-- AddForeignKey
ALTER TABLE `Account` ADD CONSTRAINT `Account_userId_fkey` FOREIGN KEY (`userId`) REFERENCES `User`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `Session` ADD CONSTRAINT `Session_userId_fkey` FOREIGN KEY (`userId`) REFERENCES `User`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `XAccount` ADD CONSTRAINT `XAccount_userId_fkey` FOREIGN KEY (`userId`) REFERENCES `User`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `PostJob` ADD CONSTRAINT `PostJob_xAccountId_fkey` FOREIGN KEY (`xAccountId`) REFERENCES `XAccount`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `NormalPostStock` ADD CONSTRAINT `NormalPostStock_xAccountId_fkey` FOREIGN KEY (`xAccountId`) REFERENCES `XAccount`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `CommentStock` ADD CONSTRAINT `CommentStock_xAccountId_fkey` FOREIGN KEY (`xAccountId`) REFERENCES `XAccount`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `TargetAccount` ADD CONSTRAINT `TargetAccount_xAccountId_fkey` FOREIGN KEY (`xAccountId`) REFERENCES `XAccount`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `PostLog` ADD CONSTRAINT `PostLog_xAccountId_fkey` FOREIGN KEY (`xAccountId`) REFERENCES `XAccount`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE `TargetTweetStock` ADD CONSTRAINT `TargetTweetStock_xAccountId_fkey` FOREIGN KEY (`xAccountId`) REFERENCES `XAccount`(`id`) ON DELETE CASCADE ON UPDATE CASCADE;

