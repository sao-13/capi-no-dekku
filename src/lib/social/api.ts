import type { CircleDetail, CircleSummary, DeckShare, FriendRow, MyProfile, MyStats, ProfilePatch, ReportInput, SharedDeck } from './types';

/**
 * The social server, one call per method. Implemented by SupabaseSocial (RPC names and `p_*`
 * parameters exactly as in supabase/migrations) and FakeSocial (tests, DEV fake mode).
 * Every failure is a SocialError.
 */
export interface SocialApi {
  getMyProfile(): Promise<MyProfile>;
  updateMyProfile(patch: ProfilePatch): Promise<void>;
  getMyStats(): Promise<MyStats>;
  listFriends(): Promise<FriendRow[]>;
  sendFriendRequest(by: { code: string } | { username: string }): Promise<'sent' | 'accepted' | 'already_friends'>;
  respondFriendRequest(friendshipId: string, accept: boolean): Promise<void>;
  removeFriend(friendshipId: string): Promise<void>;
  blockFriend(friendshipId: string): Promise<void>;
  searchProfiles(query: string): Promise<{ username: string; displayName: string }[]>;
  listCircles(): Promise<CircleSummary[]>;
  createCircle(name: string): Promise<string>;
  getCircle(circleId: string): Promise<CircleDetail>;
  rotateCircleInvite(circleId: string): Promise<string>;
  joinCircle(token: string): Promise<string>;
  leaveCircle(circleId: string): Promise<void>;
  removeCircleMember(memberId: string): Promise<void>;
  listMyShares(): Promise<DeckShare[]>;
  createDeckShare(deckId: string): Promise<string>;
  revokeDeckShare(shareId: string): Promise<void>;
  getSharedDeck(token: string): Promise<SharedDeck>;
  submitReport(report: ReportInput): Promise<void>;
}
