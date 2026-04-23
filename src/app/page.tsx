"use client"

import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import JSZip from "jszip";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Label } from "@/components/ui/label";
import { Input } from "@/components/ui/input";
import { Badge } from "@/components/ui/badge";
import { Download, Image as ImageIcon, Scissors, RotateCcw, Move, Crop, BoxSelect, Link as LinkIcon } from "lucide-react";
import { motion } from "framer-motion";

interface GridOption {
  rows: number;
  cols: number;
  label: string;
}

const GRID_OPTIONS: Record<string, GridOption> = {
  "4": { rows: 2, cols: 2, label: "4宫格（2×2）" },
  "6": { rows: 2, cols: 3, label: "6宫格（2×3）" },
  "9": { rows: 3, cols: 3, label: "9宫格（3×3）" },
  "16": { rows: 4, cols: 4, label: "16宫格（4×4）" },
  "25": { rows: 5, cols: 5, label: "25宫格（5×5）" },
};

const MIN_CROP_SIZE = 60;
const PREVIEW_SIZE = 240;

function clamp(value: number, min: number, max: number): number {
  return Math.min(Math.max(value, min), max);
}

function baseName(filename: string | undefined): string {
  return (filename || "image").replace(/\.[^.]+$/, "") || "image";
}

function revokeUrlList(urls: (string | undefined)[]): void {
  urls.forEach((url) => {
    if (url) URL.revokeObjectURL(url);
  });
}

interface Crop {
  x: number;
  y: number;
  width: number;
  height: number;
}

interface Point {
  x: number;
  y: number;
}

function createCanvasCrop(
  image: HTMLImageElement,
  crop: Crop,
  outputWidth: number,
  outputHeight: number,
  mimeType: string = "image/png"
): HTMLCanvasElement {
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, outputWidth);
  canvas.height = Math.max(1, outputHeight);
  const ctx = canvas.getContext("2d");

  if (!ctx) {
    throw new Error("Canvas context unavailable");
  }

  ctx.drawImage(
    image,
    crop.x,
    crop.y,
    crop.width,
    crop.height,
    0,
    0,
    outputWidth,
    outputHeight
  );

  return canvas;
}

function createCroppedBlob(
  image: HTMLImageElement,
  crop: Crop,
  outputWidth: number,
  outputHeight: number,
  mimeType: string = "image/png"
): Promise<Blob> {
  return new Promise((resolve, reject) => {
    try {
      const canvas = createCanvasCrop(image, crop, outputWidth, outputHeight, mimeType);
      canvas.toBlob((blob) => {
        if (!blob) {
          reject(new Error("Failed to create blob"));
          return;
        }
        resolve(blob);
      }, mimeType, 1);
    } catch (error) {
      reject(error);
    }
  });
}

function createPreviewDataUrl(
  image: HTMLImageElement,
  crop: Crop,
  outputWidth: number,
  outputHeight: number
): string {
  const canvas = createCanvasCrop(image, crop, outputWidth, outputHeight);
  return canvas.toDataURL("image/png");
}

function pointFromEvent(event: MouseEvent | TouchEvent): Point {
  if ('touches' in event && event.touches.length > 0) {
    return { x: event.touches[0].clientX, y: event.touches[0].clientY };
  }
  if ('changedTouches' in event && event.changedTouches.length > 0) {
    return { x: event.changedTouches[0].clientX, y: event.changedTouches[0].clientY };
  }
  if ('clientX' in event) {
    return { x: event.clientX, y: event.clientY };
  }
  return { x: 0, y: 0 };
}

function getInitialCrop(displayWidth: number, displayHeight: number, ratio: number = 0.86): Crop {
  const width = clamp(displayWidth * ratio, MIN_CROP_SIZE, displayWidth);
  const height = clamp(displayHeight * ratio, MIN_CROP_SIZE, displayHeight);
  return {
    x: (displayWidth - width) / 2,
    y: (displayHeight - height) / 2,
    width,
    height,
  };
}

function getHandleStyle(position: string): string {
  const common = "absolute h-3.5 w-3.5 rounded-full border-2 border-white bg-slate-900 shadow";
  switch (position) {
    case "nw":
      return `${common} -left-2 -top-2 cursor-nwse-resize`;
    case "ne":
      return `${common} -right-2 -top-2 cursor-nesw-resize`;
    case "sw":
      return `${common} -bottom-2 -left-2 cursor-nesw-resize`;
    case "se":
      return `${common} -bottom-2 -right-2 cursor-nwse-resize`;
    default:
      return common;
  }
}

interface DragState {
  mode: string;
  startX: number;
  startY: number;
  origin: Crop;
}

interface ImageInfo {
  width: number;
  height: number;
  name: string;
}

interface PreviewItem {
  index: number;
  row: number;
  col: number;
  crop: Crop;
  previewUrl: string;
  downloadUrl: string;
  fileName: string;
}

interface ZipDownload {
  url: string;
  fileName: string;
}

export default function Home() {
  const [gridKey, setGridKey] = useState<string>("9");

  const handleGridChange = (value: string | null) => {
    if (value) setGridKey(value);
  };
  const [imageSrc, setImageSrc] = useState<string | null>(null);
  const [imageEl, setImageEl] = useState<HTMLImageElement | null>(null);
  const [imageInfo, setImageInfo] = useState<ImageInfo>({ width: 0, height: 0, name: "" });
  const [cropRect, setCropRect] = useState<Crop | null>(null);
  const [dragState, setDragState] = useState<DragState | null>(null);
  const [isExporting, setIsExporting] = useState<boolean>(false);
  const [previewItems, setPreviewItems] = useState<PreviewItem[]>([]);
  const [isGeneratingPreview, setIsGeneratingPreview] = useState<boolean>(false);
  const [zipDownload, setZipDownload] = useState<ZipDownload | null>(null);
  const previewRef = useRef<HTMLDivElement | null>(null);

  const grid = GRID_OPTIONS[gridKey];
  const safeImageWidth = imageInfo.width || 1;
  const safeImageHeight = imageInfo.height || 1;

  const display = useMemo(() => {
    const ratio = safeImageWidth / safeImageHeight;
    const maxWidth = 720;
    const maxHeight = 560;

    let width = maxWidth;
    let height = width / ratio;

    if (height > maxHeight) {
      height = maxHeight;
      width = height * ratio;
    }

    return {
      width: Math.round(width),
      height: Math.round(height),
    };
  }, [safeImageWidth, safeImageHeight]);

  useEffect(() => {
    if (!imageSrc) return;
    setCropRect((prev) => {
      if (!prev) return getInitialCrop(display.width, display.height);
      return {
        x: clamp(prev.x, 0, Math.max(0, display.width - prev.width)),
        y: clamp(prev.y, 0, Math.max(0, display.height - prev.height)),
        width: clamp(prev.width, MIN_CROP_SIZE, display.width),
        height: clamp(prev.height, MIN_CROP_SIZE, display.height),
      };
    });
  }, [display.width, display.height, imageSrc]);

  useEffect(() => {
    revokeUrlList(previewItems.map((item) => item.downloadUrl));
    setPreviewItems([]);
    if (zipDownload?.url) {
      URL.revokeObjectURL(zipDownload.url);
      setZipDownload(null);
    }
  }, [imageSrc, gridKey, cropRect]);

  useEffect(() => {
    return () => {
      revokeUrlList(previewItems.map((item) => item.downloadUrl));
      if (zipDownload?.url) URL.revokeObjectURL(zipDownload.url);
    };
  }, [previewItems, zipDownload]);

  const actualCrop = useMemo(() => {
    if (!cropRect || !imageInfo.width || !imageInfo.height) return null;

    const scaleX = imageInfo.width / display.width;
    const scaleY = imageInfo.height / display.height;

    return {
      x: clamp(cropRect.x * scaleX, 0, imageInfo.width),
      y: clamp(cropRect.y * scaleY, 0, imageInfo.height),
      width: clamp(cropRect.width * scaleX, 1, imageInfo.width),
      height: clamp(cropRect.height * scaleY, 1, imageInfo.height),
    };
  }, [cropRect, imageInfo, display]);

  const cells = useMemo(() => {
    if (!actualCrop) return [];
    const cellWidth = actualCrop.width / grid.cols;
    const cellHeight = actualCrop.height / grid.rows;
    const result = [];

    for (let r = 0; r < grid.rows; r += 1) {
      for (let c = 0; c < grid.cols; c += 1) {
        result.push({
          index: r * grid.cols + c + 1,
          row: r,
          col: c,
          crop: {
            x: actualCrop.x + c * cellWidth,
            y: actualCrop.y + r * cellHeight,
            width: cellWidth,
            height: cellHeight,
          },
        });
      }
    }

    return result;
  }, [actualCrop, grid]);

  const handleFile = useCallback((file: File | undefined) => {
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      const src = reader.result as string;
      const img = new window.Image();
      img.onload = () => {
        setImageSrc(src);
        setImageEl(img);
        setImageInfo({ width: img.width, height: img.height, name: file.name || "image" });
      };
      img.src = src;
    };
    reader.readAsDataURL(file);
  }, []);

  const beginDrag = (mode: string, event: React.MouseEvent | React.TouchEvent) => {
    if (!cropRect || !previewRef.current) return;
    event.preventDefault();
    event.stopPropagation();
    const point = pointFromEvent(event as unknown as MouseEvent | TouchEvent);
    setDragState({
      mode,
      startX: point.x,
      startY: point.y,
      origin: { ...cropRect },
    });
  };

  useEffect(() => {
    const onMove = (event: MouseEvent | TouchEvent) => {
      if (!dragState || !previewRef.current) return;
      event.preventDefault();
      const point = pointFromEvent(event);
      const dx = point.x - dragState.startX;
      const dy = point.y - dragState.startY;
      const bounds = {
        width: display.width,
        height: display.height,
      };

      setCropRect(() => {
        const next = { ...dragState.origin };

        if (dragState.mode === "move") {
          next.x = clamp(dragState.origin.x + dx, 0, bounds.width - dragState.origin.width);
          next.y = clamp(dragState.origin.y + dy, 0, bounds.height - dragState.origin.height);
          return next;
        }

        if (dragState.mode === "nw") {
          const right = dragState.origin.x + dragState.origin.width;
          const bottom = dragState.origin.y + dragState.origin.height;
          next.x = clamp(dragState.origin.x + dx, 0, right - MIN_CROP_SIZE);
          next.y = clamp(dragState.origin.y + dy, 0, bottom - MIN_CROP_SIZE);
          next.width = right - next.x;
          next.height = bottom - next.y;
          return next;
        }

        if (dragState.mode === "ne") {
          const left = dragState.origin.x;
          const bottom = dragState.origin.y + dragState.origin.height;
          const nextRight = clamp(
            dragState.origin.x + dragState.origin.width + dx,
            left + MIN_CROP_SIZE,
            bounds.width
          );
          next.y = clamp(dragState.origin.y + dy, 0, bottom - MIN_CROP_SIZE);
          next.width = nextRight - left;
          next.height = bottom - next.y;
          return next;
        }

        if (dragState.mode === "sw") {
          const right = dragState.origin.x + dragState.origin.width;
          const top = dragState.origin.y;
          next.x = clamp(dragState.origin.x + dx, 0, right - MIN_CROP_SIZE);
          const nextBottom = clamp(
            dragState.origin.y + dragState.origin.height + dy,
            top + MIN_CROP_SIZE,
            bounds.height
          );
          next.width = right - next.x;
          next.height = nextBottom - top;
          return next;
        }

        if (dragState.mode === "se") {
          const left = dragState.origin.x;
          const top = dragState.origin.y;
          const nextRight = clamp(
            dragState.origin.x + dragState.origin.width + dx,
            left + MIN_CROP_SIZE,
            bounds.width
          );
          const nextBottom = clamp(
            dragState.origin.y + dragState.origin.height + dy,
            top + MIN_CROP_SIZE,
            bounds.height
          );
          next.width = nextRight - left;
          next.height = nextBottom - top;
          return next;
        }

        return next;
      });
    };

    const onEnd = () => setDragState(null);

    window.addEventListener("mousemove", onMove as any, { passive: false });
    window.addEventListener("mouseup", onEnd);
    window.addEventListener("touchmove", onMove as any, { passive: false });
    window.addEventListener("touchend", onEnd);

    return () => {
      window.removeEventListener("mousemove", onMove as any);
      window.removeEventListener("mouseup", onEnd);
      window.removeEventListener("touchmove", onMove as any);
      window.removeEventListener("touchend", onEnd);
    };
  }, [dragState, display]);

  const resetAdjustments = () => {
    if (!imageSrc) return;
    setCropRect(getInitialCrop(display.width, display.height));
  };

  const generatePreview = async () => {
    if (!imageEl || !cells.length) return;
    setIsGeneratingPreview(true);
    try {
      revokeUrlList(previewItems.map((item) => item.downloadUrl));
      const nextItems = await Promise.all(
        cells.map(async (cell) => {
          const blob = await createCroppedBlob(
            imageEl,
            cell.crop,
            Math.round(cell.crop.width),
            Math.round(cell.crop.height)
          );
          return {
            ...cell,
            previewUrl: createPreviewDataUrl(imageEl, cell.crop, PREVIEW_SIZE, PREVIEW_SIZE),
            downloadUrl: URL.createObjectURL(blob),
            fileName: `${baseName(imageInfo.name)}_${grid.rows}x${grid.cols}_${String(cell.index).padStart(2, "0")}.png`,
          };
        })
      );
      setPreviewItems(nextItems);
      if (zipDownload?.url) {
        URL.revokeObjectURL(zipDownload.url);
        setZipDownload(null);
      }
    } finally {
      setIsGeneratingPreview(false);
    }
  };

  const prepareZipDownload = async () => {
    if (!imageEl || !cells.length) return;
    setIsExporting(true);
    try {
      const zip = new JSZip();
      for (const cell of cells) {
        const blob = await createCroppedBlob(
          imageEl,
          cell.crop,
          Math.round(cell.crop.width),
          Math.round(cell.crop.height)
        );
        zip.file(
          `${baseName(imageInfo.name)}_${grid.rows}x${grid.cols}_${String(cell.index).padStart(2, "0")}.png`,
          blob
        );
      }
      const zipBlob = await zip.generateAsync({ type: "blob" });
      if (zipDownload?.url) URL.revokeObjectURL(zipDownload.url);
      setZipDownload({
        url: URL.createObjectURL(zipBlob),
        fileName: `${baseName(imageInfo.name)}_${grid.rows}x${grid.cols}_slices.zip`,
      });
    } finally {
      setIsExporting(false);
    }
  };

  return (
    <div className="min-h-screen bg-slate-50 p-6">
      <div className="mx-auto max-w-7xl space-y-6">
        <motion.div
          initial={{ opacity: 0, y: 12 }}
          animate={{ opacity: 1, y: 0 }}
          className="grid gap-6 lg:grid-cols-[380px_1fr]"
        >
          <Card className="rounded-3xl border-0 shadow-sm">
            <CardHeader>
              <CardTitle className="flex items-center gap-2 text-2xl">
                <Scissors className="h-6 w-6" />
                宫格图片提取器 Pro
              </CardTitle>
            </CardHeader>
            <CardContent className="space-y-6">
              <div className="space-y-2">
                <Label>上传图片</Label>
                <label className="flex cursor-pointer flex-col items-center justify-center rounded-2xl border border-dashed border-slate-300 bg-white p-6 text-center transition hover:bg-slate-50">
                  <ImageIcon className="mb-3 h-8 w-8 text-slate-500" />
                  <span className="text-sm text-slate-700">点击选择图片</span>
                  <span className="mt-1 text-xs text-slate-500">支持 JPG / PNG / WEBP，自动识别原图尺寸</span>
                  <Input
                    type="file"
                    accept="image/*"
                    className="hidden"
                    onChange={(e) => handleFile(e.target.files?.[0])}
                  />
                </label>
              </div>

              <div className="space-y-2">
                <Label>选择宫格</Label>
                <Select value={gridKey} onValueChange={handleGridChange}>
                  <SelectTrigger className="rounded-xl bg-white">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {Object.entries(GRID_OPTIONS).map(([key, option]) => (
                      <SelectItem key={key} value={key}>
                        {option.label}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
              </div>

              <div className="grid gap-3 sm:grid-cols-2">
                <div className="rounded-2xl bg-white p-4">
                  <div className="mb-2 flex items-center gap-2 text-sm font-medium text-slate-700">
                    <BoxSelect className="h-4 w-4" /> 原图尺寸
                  </div>
                  <div className="text-lg font-semibold text-slate-900">
                    {imageInfo.width ? `${imageInfo.width} × ${imageInfo.height}` : "等待上传"}
                  </div>
                  <div className="mt-1 text-xs text-slate-500">自动识别图片宽高并按比例显示</div>
                </div>
                <div className="rounded-2xl bg-white p-4">
                  <div className="mb-2 flex items-center gap-2 text-sm font-medium text-slate-700">
                    <Crop className="h-4 w-4" /> 提取区域
                  </div>
                  <div className="text-lg font-semibold text-slate-900">
                    {cropRect ? `${Math.round(cropRect.width)} × ${Math.round(cropRect.height)}` : "等待生成"}
                  </div>
                  <div className="mt-1 text-xs text-slate-500">支持拖动整体与四角缩放</div>
                </div>
              </div>

              <div className="rounded-2xl bg-white p-4 text-sm text-slate-600">
                <div className="mb-2 flex items-center gap-2 font-medium text-slate-800">
                  <Move className="h-4 w-4" /> 操作说明
                </div>
                <p>拖动裁切框内部可移动区域，拖动四个角点可自由缩放裁切范围。</p>
                <p className="mt-1">先调整裁切区域，再点击生成切割预览。下载改为真实链接，点击即可保存到本地。</p>
              </div>

              <div className="flex gap-3">
                <Button
                  type="button"
                  variant="outline"
                  className="flex-1 rounded-2xl"
                  onClick={resetAdjustments}
                  disabled={!imageSrc}
                >
                  <RotateCcw className="mr-2 h-4 w-4" /> 重置
                </Button>
                <Button
                  type="button"
                  className="flex-1 rounded-2xl"
                  onClick={prepareZipDownload}
                  disabled={!imageSrc || isExporting || !cells.length}
                >
                  <Download className="mr-2 h-4 w-4" /> {isExporting ? "生成 ZIP 中..." : "生成 ZIP 下载链接"}
                </Button>
              </div>

              {zipDownload && (
                <a
                  href={zipDownload.url}
                  download={zipDownload.fileName}
                  className="flex items-center justify-center gap-2 rounded-2xl border border-slate-200 bg-white px-4 py-3 text-sm font-medium text-slate-900 hover:bg-slate-50"
                >
                  <LinkIcon className="h-4 w-4" /> 点击下载 ZIP 到本地
                </a>
              )}
            </CardContent>
          </Card>

          <div className="space-y-6">
            <Card className="rounded-3xl border-0 shadow-sm">
              <CardHeader>
                <div className="flex items-center justify-between gap-4">
                  <CardTitle>预览与切割区域</CardTitle>
                  {imageSrc && (
                    <Badge variant="secondary" className="rounded-full px-3 py-1">
                      {grid.rows} × {grid.cols} · 共 {grid.rows * grid.cols} 块
                    </Badge>
                  )}
                </div>
              </CardHeader>
              <CardContent>
                {!imageSrc || !cropRect ? (
                  <div className="flex h-[560px] items-center justify-center rounded-3xl border border-dashed border-slate-300 bg-white text-slate-500">
                    上传图片后自动识别尺寸，并生成可拖拽缩放的裁切区域
                  </div>
                ) : (
                  <div className="flex justify-center">
                    <div
                      ref={previewRef}
                      className="relative overflow-hidden rounded-3xl border bg-slate-100 shadow-inner select-none touch-none"
                      style={{ width: display.width, height: display.height }}
                    >
                      <img
                        src={imageSrc}
                        alt="preview"
                        draggable={false}
                        className="pointer-events-none absolute inset-0 h-full w-full object-fill"
                      />

                      <div
                        className="absolute inset-0 bg-slate-950/40"
                        style={{
                          clipPath: `polygon(0% 0%, 0% 100%, ${cropRect.x}px 100%, ${cropRect.x}px ${cropRect.y}px, ${cropRect.x + cropRect.width}px ${cropRect.y}px, ${cropRect.x + cropRect.width}px ${cropRect.y + cropRect.height}px, ${cropRect.x}px ${cropRect.y + cropRect.height}px, ${cropRect.x}px 100%, 100% 100%, 100% 0%)`,
                        }}
                      />

                      <div
                        className="absolute border-2 border-white shadow-lg"
                        style={{
                          left: cropRect.x,
                          top: cropRect.y,
                          width: cropRect.width,
                          height: cropRect.height,
                          cursor: dragState?.mode === "move" ? "grabbing" : "grab",
                        }}
                        onMouseDown={(e) => beginDrag("move", e)}
                        onTouchStart={(e) => beginDrag("move", e)}
                      >
                        {Array.from({ length: grid.rows - 1 }).map((_, i) => (
                          <div
                            key={`h-${i}`}
                            className="absolute left-0 right-0 border-t border-dashed border-white/90"
                            style={{ top: `${((i + 1) / grid.rows) * 100}%` }}
                          />
                        ))}
                        {Array.from({ length: grid.cols - 1 }).map((_, i) => (
                          <div
                            key={`v-${i}`}
                            className="absolute top-0 bottom-0 border-l border-dashed border-white/90"
                            style={{ left: `${((i + 1) / grid.cols) * 100}%` }}
                          />
                        ))}

                        <div className={getHandleStyle("nw")} onMouseDown={(e) => beginDrag("nw", e)} onTouchStart={(e) => beginDrag("nw", e)} />
                        <div className={getHandleStyle("ne")} onMouseDown={(e) => beginDrag("ne", e)} onTouchStart={(e) => beginDrag("ne", e)} />
                        <div className={getHandleStyle("sw")} onMouseDown={(e) => beginDrag("sw", e)} onTouchStart={(e) => beginDrag("sw", e)} />
                        <div className={getHandleStyle("se")} onMouseDown={(e) => beginDrag("se", e)} onTouchStart={(e) => beginDrag("se", e)} />
                      </div>
                    </div>
                  </div>
                )}
              </CardContent>
            </Card>

            <Card className="rounded-3xl border-0 shadow-sm">
              <CardHeader>
                <div className="flex items-center justify-between gap-4">
                  <CardTitle>切割结果预览</CardTitle>
                  <Button
                    type="button"
                    className="rounded-2xl"
                    onClick={generatePreview}
                    disabled={!imageSrc || !cells.length || isGeneratingPreview}
                  >
                    <Scissors className="mr-2 h-4 w-4" /> {isGeneratingPreview ? "生成中..." : "生成切割预览"}
                  </Button>
                </div>
              </CardHeader>
              <CardContent>
                {!imageSrc || !actualCrop ? (
                  <div className="text-sm text-slate-500">上传图片后可生成切割结果预览。</div>
                ) : !previewItems.length ? (
                  <div className="rounded-2xl border border-dashed border-slate-300 bg-slate-50 p-6 text-sm text-slate-500">
                    当前还没有生成预览。调整好裁切区域后，点击右上角“生成切割预览”。
                  </div>
                ) : (
                  <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
                    {previewItems.map((cell) => (
                      <motion.div
                        key={cell.index}
                        initial={{ opacity: 0, y: 8 }}
                        animate={{ opacity: 1, y: 0 }}
                        className="overflow-hidden rounded-2xl border bg-white p-3 shadow-sm"
                      >
                        <div className="mb-2 flex items-center justify-between gap-2">
                          <div className="text-sm font-medium text-slate-800">第 {cell.index} 块</div>
                          <a
                            href={cell.downloadUrl}
                            download={cell.fileName}
                            className="inline-flex items-center rounded-xl border border-slate-200 px-3 py-1.5 text-xs font-medium text-slate-900 hover:bg-slate-50"
                          >
                            下载
                          </a>
                        </div>
                        <div className="overflow-hidden rounded-xl bg-slate-100">
                          <img src={cell.previewUrl} alt={`第 ${cell.index} 块预览`} className="aspect-square h-full w-full object-cover" />
                        </div>
                        <div className="mt-2 text-xs text-slate-500">
                          行 {cell.row + 1} · 列 {cell.col + 1}
                        </div>
                      </motion.div>
                    ))}
                  </div>
                )}
              </CardContent>
            </Card>
          </div>
        </motion.div>
      </div>
    </div>
  );
}
