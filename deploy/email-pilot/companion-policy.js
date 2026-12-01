'use strict';

// The public companion exposes the signed-in user's self-service routes.
const { createRequire } = require('node:module');
const api = createRequire('/app/apps/api/package.json');
const { emailBusinessPolicy } = api('./src/production/email-business-server');
const paths = {
  GET: [
    /^home-bootstrap$/,
    /^(?:messages|characters|memory-threads|complaints|deletion-jobs|content-rights-reviews)\/[\w-]+$/,
    /^messages\/[\w-]+\/memory-references$/, /^characters\/[\w-]+\/preferences$/,
    /^(?:memory-threads|memory-topics|proactive-preferences|proactive-messages|proactive-events|emergency-contact|companion-plans)$/,
    /^privacy\/(?:automatic-memory|raw-interaction-retention|trial-behavior|companion-features)$/, /^data-exports\/relationship-profile$/
  ],
  POST: [
    /^(?:trial-feedback|trial-behavior-events|proactive-events|complaints|account-deletions|characters\/imports)$/,
    /^privacy\/(?:automatic-memory|raw-interaction-retention|trial-behavior|companion-features)$/,
    /^characters\/[\w-]+\/(?:world-state\/reset|persona-versions(?:\/\d+\/restore)?)$/,
    /^memory-candidates\/[\w-]+\/(?:confirm|confirm-edited|reject|undo-reject)$/,
    /^(?:messages\/[\w-]+\/feedback|notifications\/[\w-]+\/read|content-rights-reviews\/[\w-]+\/appeals|proactive-events\/[\w-]+\/trigger)$/
  ],
  PATCH: [/^(?:characters\/[\w-]+(?:\/world-state)?|relationship-assets\/[\w-]+)$/],
  PUT: [/^(?:characters\/[\w-]+\/preferences|emergency-contact|proactive-preferences)$/],
  DELETE: [/^(?:(?:conversations|relationship-assets|proactive-events)\/[\w-]+|emergency-contact)$/]
};
function companionPolicy(request) {
  if (emailBusinessPolicy(request)) return true;
  const prefix = '/api/v1/';
  return request.pathname.startsWith(prefix) && Boolean(paths[request.method]?.some(pattern => pattern.test(request.pathname.slice(prefix.length))));
}
module.exports = { companionPolicy };
