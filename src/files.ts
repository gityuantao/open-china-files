export function save(data: Blob | BlobPart, type: string, name: string) {
  const url = URL.createObjectURL(data instanceof Blob ? data : new Blob([data], { type }));
  Object.assign(document.createElement('a'), { href: url, download: name }).click();
  setTimeout(() => URL.revokeObjectURL(url), 60_000);
}

/** 整个页面都能接文件，免得没对准框时浏览器直接下载走 */
export function onFilesDropped(highlight: HTMLElement, receive: (files: File[]) => void) {
  for (const type of ['dragover', 'dragleave', 'drop'] as const) {
    document.addEventListener(type, (event) => {
      event.preventDefault();
      highlight.classList.toggle('over', type === 'dragover');
      const files = type === 'drop' ? [...(event.dataTransfer?.files ?? [])] : [];
      if (files.length) receive(files);
    });
  }
}
