"""PyInstaller 入口；应用代码继续由 solvemate_local 包维护。"""

import sys

from solvemate_local.desktop import main
from solvemate_local.image_pdf import main as image_worker

if __name__ == "__main__":
    if sys.argv[1:2] == ["--image-pdf-worker"]:
        del sys.argv[1]
        image_worker()
    else:
        main()
