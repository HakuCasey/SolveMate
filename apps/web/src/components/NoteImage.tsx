import { lazy, Suspense, useEffect, useState } from "react";
import { defaultUrlTransform } from "react-markdown";
import { logError } from "../logger";
import {
  noteImageName,
  noteImagePresentation,
  readNoteImage,
} from "./note-images";
import styles from "./NoteImage.module.css";

const NoteImagePreview = lazy(() => import("./NoteImagePreview"));

type ImagePresentation = {
  alt: string;
  title?: string;
  width?: number;
  preview?: boolean;
};

function NoteImageDisplay({
  preview,
  ...imageProps
}: ImagePresentation & { src?: string; onError?: () => void }) {
  const [dimensions, setDimensions] = useState<{
    width: number;
    height: number;
  }>();
  const image = <img {...imageProps} draggable={preview ? undefined : false} />;
  if (!preview || !imageProps.src) return image;
  return (
    <>
      <button
        type="button"
        className={styles.open}
        aria-label={imageProps.alt ? `查看大图：${imageProps.alt}` : "查看大图"}
        onClick={(event) => {
          const image = event.currentTarget.querySelector("img");
          if (image?.naturalWidth && image.naturalHeight) {
            setDimensions({
              width: image.naturalWidth,
              height: image.naturalHeight,
            });
          }
        }}
      >
        {image}
      </button>
      {dimensions && (
        <Suspense fallback={null}>
          <NoteImagePreview
            src={imageProps.src}
            alt={imageProps.alt}
            {...dimensions}
            onClose={() => setDimensions(undefined)}
          />
        </Suspense>
      )}
    </>
  );
}

function StoredNoteImage({
  name,
  ...presentation
}: ImagePresentation & { name: string }) {
  const [url, setUrl] = useState("");
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    const request = new AbortController();
    let objectUrl: string | undefined;
    void readNoteImage(name, request.signal)
      .then((blob) => {
        if (request.signal.aborted) return;
        objectUrl = URL.createObjectURL(blob);
        setUrl(objectUrl);
      })
      .catch((failure) => {
        if (request.signal.aborted) return;
        logError("Could not load a note image.", failure);
        setFailed(true);
      });
    return () => {
      request.abort();
      if (objectUrl) URL.revokeObjectURL(objectUrl);
    };
  }, [name]);

  const { alt } = presentation;
  if (failed) return <span>图片无法读取{alt && `（${alt}）`}</span>;
  if (!url) return <span>正在读取图片…</span>;
  return (
    <NoteImageDisplay
      {...presentation}
      src={url}
      onError={() => setFailed(true)}
    />
  );
}

export function NoteImage({
  source,
  alt = "",
  title,
  width,
  preview,
}: Omit<ImagePresentation, "alt"> & {
  source: string;
  alt?: string;
}) {
  const image = noteImagePresentation(source);
  const presentation = { alt, title, width: width ?? image.width, preview };
  const name = noteImageName(image.source);
  return name ? (
    <StoredNoteImage key={name} name={name} {...presentation} />
  ) : (
    <NoteImageDisplay
      src={defaultUrlTransform(image.source) || undefined}
      {...presentation}
    />
  );
}
