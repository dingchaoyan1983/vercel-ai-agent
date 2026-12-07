import { extensions } from '../config';
import { buildContext, type RequestContext } from './request-context';

/** Build the RequestContext for a user id using the configured data root. */
export function contextForUser(userId: string): RequestContext {
  return buildContext(userId, extensions.baseDir);
}
