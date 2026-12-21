export async function downloadExport(exported: { downloadUrl: string; fileName: string }): Promise<void> {
  const downloadResponse = await fetch(exported.downloadUrl);
  if (!downloadResponse.ok) {
    throw new Error(`CSV download failed (HTTP ${downloadResponse.status})`);
  }
  const blobUrl = URL.createObjectURL(await downloadResponse.blob());
  try {
    const anchor = document.createElement('a');
    anchor.href = blobUrl;
    anchor.download = exported.fileName;
    anchor.hidden = true;
    document.body.append(anchor);
    anchor.click();
    anchor.remove();
  } finally {
    URL.revokeObjectURL(blobUrl);
  }
}
