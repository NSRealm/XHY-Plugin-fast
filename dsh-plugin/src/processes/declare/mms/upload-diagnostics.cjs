'use strict';

// C2, C6: classify plugin HTTP and COS upload failures without leaking credentials.
function diagnostic(error, stage) {
  const code = [
    'MODULE_NOT_FOUND',
    'ETIMEDOUT',
    'ECONNRESET',
    'ENOTFOUND',
    'EACCES',
    'EPERM',
    'ENOENT',
    'ABORT_ERR',
    'API_ERROR',
    'SESSION_EXPIRED',
    'VERSION_REQUIRED',
    'TRANSPORT_UNKNOWN',
    'SENSITIVE_FILE_BLOCKED',
  ].includes(error?.code)
    ? error.code
    : undefined;
  const category = [
    'local-dependency',
    'authorization-rejected',
    'authorization-invalid',
    'integrity-mismatch',
    'network-unknown',
    'non-json-response',
  ].includes(error?.category)
    ? error.category
    : code === 'MODULE_NOT_FOUND'
    ? 'local-dependency'
    : code === 'SESSION_EXPIRED' || code === 'VERSION_REQUIRED' || (stage === 'authorizing' && code === 'API_ERROR')
    ? 'authorization-rejected'
    : code === 'TRANSPORT_UNKNOWN'
    ? 'network-unknown'
    : stage === 'registering'
    ? 'registration-unknown'
    : ['ETIMEDOUT', 'ECONNRESET', 'ENOTFOUND', 'ABORT_ERR'].includes(code) ||
      ['TimeoutError', 'AbortError', 'TypeError'].includes(error?.name)
    ? 'network-unknown'
    : 'failure-or-unknown';
  return {
    stage,
    category,
    ...(Number.isInteger(error?.httpStatus) ? { httpStatus: error.httpStatus } : {}),
    ...(Number.isFinite(error?.errno) ? { errno: error.errno } : {}),
    ...(code ? { code } : {}),
    automaticRetry: false,
  };
}
function failure(category, httpStatus, errno) {
  return Object.assign(Error(category), {
    category,
    httpStatus,
    errno: Number.isFinite(Number(errno)) ? Number(errno) : undefined,
  });
}
module.exports = { diagnostic, failure };
