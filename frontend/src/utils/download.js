export function downloadBlob(blob, filename) {
  const url = URL.createObjectURL(blob)
  const link = document.createElement('a')
  try {
    link.href = url
    link.download = filename
    document.body.appendChild(link)
    link.click()
  } finally {
    link.remove()
    // Allow the browser to start reading the download before releasing it.
    setTimeout(() => URL.revokeObjectURL(url), 1000)
  }
}
