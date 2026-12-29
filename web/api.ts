import { t } from './i18n.ts';

export async function api<T>(method: string, path: string, body?: unknown, signal?: AbortSignal): Promise<T> {
  let response: Response;
  try {
    response = await fetch(`/api${path}`, {
      method,
      headers: { 'x-strimingan': '1' },
      ...(body !== undefined && { body: JSON.stringify(body) }),
      ...(signal && { signal }),
    });
  } catch (error) {
    if (signal?.aborted) throw error;
    throw new Error(t.serverDown);
  }
  const data = await response.json().catch(() => null);
  if (!response.ok) throw new Error(data?.error ?? t.somethingWrong);
  return data as T;
}
