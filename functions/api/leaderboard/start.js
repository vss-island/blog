import { handleStartRequest } from "../../../cloudflare/leaderboard.js";

export const onRequest = (context) => handleStartRequest(context);
