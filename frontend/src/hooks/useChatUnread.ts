import { useQuery } from "@tanstack/react-query";
import { fetchChannels } from "../api/chat.api";
import { unreadTotals, type ChatUnreadTotals } from "../utils/chat";

/*
 * Unread totals for the sidebar's Team Chat link. Away from Team Chat there is
 * no live connection, so the channel list is fetched again every 30 s (and when
 * the tab comes back into focus). While the Team Chat page is open it writes
 * its live totals into the same cache entry and polling pauses.
 */

const POLL_MS = 30_000;

export const chatUnreadKey = (workspaceId: string | undefined) => ["chat-unread", workspaceId] as const;

export const useChatUnreadTotals = (workspaceId: string | undefined, options: { live: boolean }) =>
  useQuery<ChatUnreadTotals, Error>({
    queryKey: chatUnreadKey(workspaceId),
    queryFn: async () => unreadTotals(await fetchChannels(workspaceId as string)),
    enabled: Boolean(workspaceId) && !options.live,
    refetchInterval: POLL_MS,
    refetchOnWindowFocus: true,
    // Fresh for a moment, so leaving Team Chat keeps its live totals instead of
    // racing the last "read" request with a refetch.
    staleTime: 10_000,
    // A badge is not worth an error or a retry storm: keep the last value.
    retry: false,
  });
