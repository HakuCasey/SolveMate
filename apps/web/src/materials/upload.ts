export const materialUploadAccept = ".pdf,.pptx,.jpg,.jpeg,.png,.webp";
const maxBytes = 100 * 1024 * 1024;

export function isImageUpload(file: Pick<File, "name">) {
  return /\.(jpe?g|png|webp)$/i.test(file.name);
}

export function imageBatchError(files: File[]) {
  if (!files.some(isImageUpload)) return "";
  if (files.some((file) => !isImageUpload(file)))
    return "图片请和 PDF、PPTX 分开上传。";
  if (files.length > 100) return "一次最多上传 100 张图片。";
  if (files.reduce((sum, file) => sum + file.size, 0) > maxBytes)
    return "图片总大小超过 100 MiB，请拆分后上传。";
  return "";
}
/** 在文件进入上传步骤前检查格式和大小，实际内容仍由本机服务校验。 */
export function uploadFileError(file: Pick<File, "name" | "size">): string {
  if (!/\.(pdf|pptx)$/i.test(file.name) && !isImageUpload(file))
    return "请上传 PDF、PPTX、JPEG、PNG 或 WebP。";
  if (file.size === 0) return "文件为空，请重新选择。";
  if (file.size > maxBytes) return "文件超过 100 MiB，请拆分或压缩后上传。";
  return "";
}
