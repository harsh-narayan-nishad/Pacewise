"use client";

import React from "react";
import { Camera, LogOut, Trash2 } from "lucide-react";
import { Card } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Avatar } from "@/components/ui/Avatar";
import { useAuth } from "@/lib/api/AuthContext";
import { devDataStore } from "@/lib/devData/store";
import { useCurrentUser, useDevStoreVersion } from "@/lib/devData/useDevStore";
import { useAvatarUpload } from "@/components/Profile/useAvatarUpload";

/** One read-only line of account details. */
function Detail({ label, value }: { label: string; value: React.ReactNode }) {
  return (
    <div className="flex items-baseline justify-between gap-4 border-b border-overlay/10 py-3 last:border-0">
      <span className="text-sm text-ink-muted">{label}</span>
      <span className="min-w-0 truncate text-right text-sm text-ink">{value}</span>
    </div>
  );
}

/**
 * The profile's Settings tab: settings for the signed-in person's own profile only — photo, account details
 * and signing out. (Reading preferences live on the /settings page.)
 */
export function ProfileSettingsPanel({ userId }: { userId: string }) {
  useDevStoreVersion();
  const currentUser = useCurrentUser();
  const { user: account, logout } = useAuth();
  const photo = useAvatarUpload(userId);
  const hasPhoto = Boolean(devDataStore.getAvatar(userId));

  if (!currentUser || currentUser.id !== userId) return null;

  return (
    <div className="space-y-5">
      <Card>
        <div className="mb-4 text-sm text-ink-muted">Profile photo</div>
        <div className="flex flex-wrap items-center gap-4">
          <Avatar userId={userId} size={72} />
          <input ref={photo.inputRef} type="file" accept="image/png,image/jpeg,image/webp,image/gif" className="hidden" onChange={(e) => void photo.onFile(e.target.files?.[0])} />
          <div className="flex flex-wrap gap-2">
            <Button size="sm" variant="outline" onClick={photo.choose} disabled={photo.busy}>
              <Camera className="h-4 w-4" /> {hasPhoto ? "Change photo" : "Upload photo"}
            </Button>
            {hasPhoto && (
              <Button size="sm" variant="ghost" onClick={photo.remove}>
                <Trash2 className="h-4 w-4" /> Remove photo
              </Button>
            )}
          </div>
        </div>
        {photo.error && <p className="mt-3 text-xs text-accent-extreme">{photo.error}</p>}
      </Card>

      <Card>
        <div className="mb-1 text-sm text-ink-muted">Account</div>
        <Detail label="Name" value={currentUser.name} />
        <Detail label="Username" value={`@${currentUser.username}`} />
        {account?.email && <Detail label="Email" value={account.email} />}
        <Detail label="Interests" value={currentUser.interests.length ? currentUser.interests.join(", ") : "None yet"} />
      </Card>

      <Card>
        <div className="mb-3 text-sm text-ink-muted">Session</div>
        <Button size="sm" variant="outline" onClick={() => void logout()} className="text-accent-extreme">
          <LogOut className="h-4 w-4" /> Log out
        </Button>
      </Card>
    </div>
  );
}
