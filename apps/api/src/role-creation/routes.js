'use strict';
// Shared by the private app and the email edge policy. No wildcard proxy.
const paths = {
  GET: /^(?:role-(?:catalog|imports|drafts|drafts\/[\w-]+(?:\/commit)?|(?:proposals|matches|rehearsals|operations)\/[\w-]+)|characters\/[\w-]+\/adjustment-state|conversations\/[\w-]+\/intro|privacy\/role-creation)$/,
  POST: /^(?:role-(?:drafts|matches|proposals|creation-events|drafts\/[\w-]+\/(?:review|rehearsals|commit)|rehearsals\/[\w-]+\/turns|proposals\/[\w-]+\/apply|adjustments\/[\w-]+\/undo)|privacy\/role-creation)$/,
  DELETE: /^(?:role-(?:drafts|proposals|rehearsals)\/[\w-]+|conversations\/[\w-]+\/intro\/[\w-]+)$/,
  PATCH: /^role-drafts\/[\w-]+$/
};
function isRoleRoute(method,path) {
  return path.startsWith('/api/v1/') && Object.hasOwn(paths,method) && paths[method].test(path.slice(8));
}
module.exports={isRoleRoute};
