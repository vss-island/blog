import { handleLeaderboardRequest } from "../../cloudflare/leaderboard.js";

export const onRequest = (context) => handleLeaderboardRequest(context);
