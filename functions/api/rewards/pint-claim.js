import { handlePintClaimRequest } from "../../../cloudflare/rewards.js";

export const onRequest = (context) => handlePintClaimRequest(context);
