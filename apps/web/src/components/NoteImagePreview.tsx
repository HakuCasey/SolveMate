import Lightbox from "yet-another-react-lightbox";
import Zoom from "yet-another-react-lightbox/plugins/zoom";
import "yet-another-react-lightbox/styles.css";

export default function NoteImagePreview({
  onClose,
  ...image
}: {
  src: string;
  alt: string;
  width: number;
  height: number;
  onClose: () => void;
}) {
  return (
    <Lightbox
      open
      close={onClose}
      slides={[image]}
      plugins={[Zoom]}
      zoom={{ scrollToZoom: true, maxZoomPixelRatio: 3 }}
      controller={{ closeOnBackdropClick: true, aria: true }}
      carousel={{ finite: true }}
      render={{ buttonPrev: () => null, buttonNext: () => null }}
      labels={{
        Close: "关闭大图",
        "Zoom in": "放大",
        "Zoom out": "缩小",
      }}
    />
  );
}
