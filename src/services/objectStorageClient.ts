import type { AppSettings, AttachmentStorageProvider } from '../types/openchat';
import { isSecureEndpointUrl } from '../utils/url';
import { createId } from '../utils/messages';

export interface UploadedObjectResult {
  url: string;
  objectKey?: string;
  storageProvider: AttachmentStorageProvider;
}

/**
 * Faz upload de um Blob/arquivo para o serviço de Armazenamento de Objetos configurado
 * (ex.: endpoint de URL pré-assinada S3/R2/MinIO). Caso não haja endpoint configurado,
 * mantém fallback seguro sem bloquear o usuário.
 */
export async function uploadBlobToObjectStorage(
  blob: Blob,
  fileName: string,
  mimeType: string,
  settings: AppSettings,
  authToken?: string
): Promise<UploadedObjectResult | null> {
  const endpoint = settings.objectStorageUploadEndpoint.trim();
  if (!endpoint || !isSecureEndpointUrl(endpoint)) {
    return null;
  }

  const objectKey = `attachments/${new Date().toISOString().slice(0, 10)}/${createId('obj')}-${fileName.replace(/[^a-zA-Z0-9._-]/g, '_')}`;

  const headers: Record<string, string> = {
    'Content-Type': 'application/json',
  };
  if (authToken) {
    headers.Authorization = `Bearer ${authToken}`;
  }

  // 1. Solicita URL pré-assinada para upload (padrão S3/R2 presigner)
  const presignRes = await fetch(endpoint, {
    method: 'POST',
    headers,
    body: JSON.stringify({
      fileName,
      objectKey,
      contentType: mimeType,
      sizeBytes: blob.size,
    }),
  });

  if (!presignRes.ok) {
    throw new Error(`Falha ao obter URL de upload (${presignRes.status}).`);
  }

  const presignJson = (await presignRes.json()) as {
    uploadUrl?: string;
    publicUrl?: string;
    url?: string;
    objectKey?: string;
    key?: string;
  };

  const uploadUrl = presignJson.uploadUrl;
  const resolvedKey = presignJson.objectKey || presignJson.key || objectKey;
  const publicBase = settings.objectStoragePublicBaseUrl.trim().replace(/\/+$/, '');
  const resolvedPublicUrl =
    presignJson.publicUrl ||
    presignJson.url ||
    (publicBase ? `${publicBase}/${resolvedKey}` : '');

  if (uploadUrl) {
    const putRes = await fetch(uploadUrl, {
      method: 'PUT',
      headers: {
        'Content-Type': mimeType || 'application/octet-stream',
      },
      body: blob,
    });
    if (!putRes.ok) {
      throw new Error(`Falha ao enviar arquivo para Object Storage (${putRes.status}).`);
    }
  }

  if (!resolvedPublicUrl) {
    return null;
  }

  return {
    url: resolvedPublicUrl,
    objectKey: resolvedKey,
    storageProvider: 's3_presigned',
  };
}

export function base64ToBlob(b64: string, mimeType = 'image/png'): Blob {
  const cleanB64 = b64.includes(',') ? b64.split(',')[1] : b64;
  const binary = atob(cleanB64);
  const bytes = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i++) {
    bytes[i] = binary.charCodeAt(i);
  }
  return new Blob([bytes], { type: mimeType });
}
