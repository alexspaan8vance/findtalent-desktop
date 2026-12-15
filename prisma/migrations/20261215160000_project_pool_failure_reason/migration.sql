-- Why a pool match failed (short code, shown to the recruiter).
ALTER TABLE "ProjectPool" ADD COLUMN "failureReason" TEXT;
