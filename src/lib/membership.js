// The server scopes its response by destination and includes the
// applicant's own history. Count only requests the viewer can decide.
export function membershipInbox(rows, user) {
  if (!user || user.is_system_admin) return []
  return rows.filter(r => r.status === 'pending' && r.user_id !== user.id
    && (r.kind === 'club_change' || !r.target_approved_at))
}
