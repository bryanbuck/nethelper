-- Per-switch opt-in: back up a cloud-managed switch's config over SSH.
ALTER TABLE "Device" ADD COLUMN "sshConfigBackup" BOOLEAN NOT NULL DEFAULT false;
