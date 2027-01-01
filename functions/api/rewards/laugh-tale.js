import { handleLaughTaleRequest } from "../../../cloudflare/rewards.js";

export const onRequest = (context) => handleLaughTaleRequest(context);
