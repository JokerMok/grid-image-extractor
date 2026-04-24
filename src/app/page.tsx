"use client";

import Image from "next/image";
import React, { useEffect, useMemo, useRef, useState } from "react";
import JSZip from "jszip";
import { motion } from "framer-motion";
import {
  BoxSelect,
  Crop,
  Download,
  Image as ImageIcon,
  Link as LinkIcon,
  Move,
  RotateCcw,
  ScanSearch,
  Scissors,
  SlidersHorizontal,
  Sparkles,
} from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";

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

const PREVIEW_SIZE = 240;
const MIN_CELL_SIZE = 24;
const MAX_DETECTION_SIDE = 420;
const DEFAULT_CELL_ADJUSTMENT = { offsetX: 0, offsetY: 0, widthAdjust: 0, heightAdjust: 0 };
const EXPORT_OPTIONS = [
  { value: "1", label: "原尺寸（1x）", multiplier: 1 },
  { value: "2", label: "高清放大（2x）", multiplier: 2 },
  { value: "3", label: "超清放大（3x）", multiplier: 3 },
  { value: "4", label: "超清放大（4x）", multiplier: 4 },
] as const;

interface CropRect {
  x: number;
  y: number;
  width: number;
  height: number;
}

interface Point {
  x: number;
  y: number;
}

interface ImageInfo {
  width: number;
  height: number;
  name: string;
}

interface GridGuide {
  left: number;
  right: number;
  top: number;
  bottom: number;
  verticals: number[];
  horizontals: number[];
}

interface CellAdjustment {
  offsetX: number;
  offsetY: number;
  widthAdjust: number;
  heightAdjust: number;
}

interface CellData {
  id: string;
  index: number;
  row: number;
  col: number;
  baseCrop: CropRect;
  crop: CropRect;
}

interface PreviewItem extends CellData {
  previewUrl: string;
  downloadUrl: string;
  fileName: string;
}

interface ZipDownload {
  url: string;
  fileName: string;
}

type ExportOption = (typeof EXPORT_OPTIONS)[number];

interface DetectionResult {
  gridKey: string;
  guide: GridGuide;
  confidence: number;
}

interface DragState {
  axis: "x" | "y";
  index: number;
  startX: number;
  startY: number;
  originGuide: GridGuide;
}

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

function pointFromEvent(event: MouseEvent | TouchEvent): Point {
  if ("touches" in event && event.touches.length > 0) {
    return { x: event.touches[0].clientX, y: event.touches[0].clientY };
  }
  if ("changedTouches" in event && event.changedTouches.length > 0) {
    return { x: event.changedTouches[0].clientX, y: event.changedTouches[0].clientY };
  }
  if ("clientX" in event) {
    return { x: event.clientX, y: event.clientY };
  }
  return { x: 0, y: 0 };
}

function createCanvasCrop(
  image: HTMLImageElement,
  crop: CropRect,
  outputWidth: number,
  outputHeight: number
): HTMLCanvasElement {
  const canvas = document.createElement("canvas");
  canvas.width = Math.max(1, outputWidth);
  canvas.height = Math.max(1, outputHeight);
  const ctx = canvas.getContext("2d");

  if (!ctx) {
    throw new Error("Canvas context unavailable");
  }

  ctx.imageSmoothingEnabled = true;
  ctx.imageSmoothingQuality = "high";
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
  crop: CropRect,
  outputWidth: number,
  outputHeight: number,
  mimeType: string = "image/png"
): Promise<Blob> {
  return new Promise((resolve, reject) => {
    try {
      const canvas = createCanvasCrop(image, crop, outputWidth, outputHeight);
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
  crop: CropRect,
  outputWidth: number,
  outputHeight: number
): string {
  const canvas = createCanvasCrop(image, crop, outputWidth, outputHeight);
  return canvas.toDataURL("image/png");
}

function getGuideBounds(guide: GridGuide) {
  return {
    width: Math.max(1, guide.right - guide.left),
    height: Math.max(1, guide.bottom - guide.top),
  };
}

function getAdjustmentKey(row: number, col: number): string {
  return `${row}-${col}`;
}

function smoothValues(values: number[], radius: number): number[] {
  return values.map((_, index) => {
    let total = 0;
    let count = 0;
    for (let offset = -radius; offset <= radius; offset += 1) {
      const nextIndex = index + offset;
      if (nextIndex < 0 || nextIndex >= values.length) continue;
      total += values[nextIndex];
      count += 1;
    }
    return count ? total / count : values[index];
  });
}

function extractLuma(image: HTMLImageElement) {
  const scale = Math.min(1, MAX_DETECTION_SIDE / Math.max(image.width, image.height));
  const width = Math.max(8, Math.round(image.width * scale));
  const height = Math.max(8, Math.round(image.height * scale));
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const ctx = canvas.getContext("2d", { willReadFrequently: true });

  if (!ctx) {
    throw new Error("Canvas context unavailable");
  }

  ctx.drawImage(image, 0, 0, width, height);
  const data = ctx.getImageData(0, 0, width, height).data;
  const luma = new Float32Array(width * height);

  for (let i = 0; i < width * height; i += 1) {
    const idx = i * 4;
    const alpha = data[idx + 3] / 255;
    const r = data[idx] * alpha + 255 * (1 - alpha);
    const g = data[idx + 1] * alpha + 255 * (1 - alpha);
    const b = data[idx + 2] * alpha + 255 * (1 - alpha);
    luma[i] = r * 0.299 + g * 0.587 + b * 0.114;
  }

  return { width, height, scale, luma };
}

function buildAxisActivity(
  luma: Float32Array,
  width: number,
  height: number,
  axis: "x" | "y"
): number[] {
  if (axis === "x") {
    const values = new Array<number>(width).fill(0);
    for (let x = 1; x < width; x += 1) {
      let total = 0;
      for (let y = 0; y < height; y += 1) {
        total += Math.abs(luma[y * width + x] - luma[y * width + x - 1]);
      }
      values[x] = total / height;
    }
    return smoothValues(values, 2);
  }

  const values = new Array<number>(height).fill(0);
  for (let y = 1; y < height; y += 1) {
    let total = 0;
    for (let x = 0; x < width; x += 1) {
      total += Math.abs(luma[y * width + x] - luma[(y - 1) * width + x]);
    }
    values[y] = total / width;
  }
  return smoothValues(values, 2);
}

function getContentBounds(values: number[], size: number) {
  const average = values.reduce((sum, value) => sum + value, 0) / Math.max(1, values.length);
  const threshold = average * 0.55;
  const edgeWindow = Math.max(6, Math.round(size * 0.2));

  let start = 0;
  for (let i = 0; i < edgeWindow; i += 1) {
    if (values[i] > threshold) {
      start = i;
      break;
    }
  }

  let end = size - 1;
  for (let i = size - 1; i >= Math.max(0, size - edgeWindow); i -= 1) {
    if (values[i] > threshold) {
      end = i;
      break;
    }
  }

  if (end - start < size * 0.45) {
    return { start: 0, end: size - 1 };
  }

  return {
    start: clamp(start - 2, 0, size - 1),
    end: clamp(end + 2, 0, size - 1),
  };
}

function findValleyNear(values: number[], center: number, windowRadius: number): number {
  const start = clamp(Math.round(center - windowRadius), 0, values.length - 1);
  const end = clamp(Math.round(center + windowRadius), 0, values.length - 1);
  let bestIndex = start;
  let bestValue = Number.POSITIVE_INFINITY;

  for (let i = start; i <= end; i += 1) {
    if (values[i] < bestValue) {
      bestValue = values[i];
      bestIndex = i;
    }
  }

  return bestIndex;
}

function scoreGuides(dividers: number[], start: number, end: number, segments: number, values: number[]) {
  const averageActivity = values.reduce((sum, value) => sum + value, 0) / Math.max(1, values.length);
  const boundaries = [start, ...dividers, end];
  const gaps: number[] = [];

  for (let i = 0; i < boundaries.length - 1; i += 1) {
    gaps.push(boundaries[i + 1] - boundaries[i]);
  }

  const averageGap = gaps.reduce((sum, value) => sum + value, 0) / Math.max(1, gaps.length);
  const regularity =
    gaps.reduce((sum, value) => sum + Math.abs(value - averageGap), 0) /
    Math.max(1, gaps.length * averageGap);
  const dividerDepth =
    dividers.reduce((sum, index) => sum + values[index], 0) /
    Math.max(1, dividers.length * Math.max(1, averageActivity));

  return dividerDepth + regularity + Math.abs(gaps.length - segments) * 0.25;
}

function estimateGuideForGrid(image: HTMLImageElement, grid: GridOption): { guide: GridGuide; score: number } {
  const sample = extractLuma(image);
  const xActivity = buildAxisActivity(sample.luma, sample.width, sample.height, "x");
  const yActivity = buildAxisActivity(sample.luma, sample.width, sample.height, "y");
  const xBounds = getContentBounds(xActivity, sample.width);
  const yBounds = getContentBounds(yActivity, sample.height);
  const searchX = Math.max(4, Math.round((xBounds.end - xBounds.start) / (grid.cols * 4)));
  const searchY = Math.max(4, Math.round((yBounds.end - yBounds.start) / (grid.rows * 4)));

  const verticals = Array.from({ length: Math.max(0, grid.cols - 1) }, (_, index) => {
    const target = xBounds.start + ((index + 1) / grid.cols) * (xBounds.end - xBounds.start);
    return findValleyNear(xActivity, target, searchX);
  });

  const horizontals = Array.from({ length: Math.max(0, grid.rows - 1) }, (_, index) => {
    const target = yBounds.start + ((index + 1) / grid.rows) * (yBounds.end - yBounds.start);
    return findValleyNear(yActivity, target, searchY);
  });

  const scaleBack = 1 / sample.scale;
  const guide: GridGuide = {
    left: xBounds.start * scaleBack,
    right: xBounds.end * scaleBack,
    top: yBounds.start * scaleBack,
    bottom: yBounds.end * scaleBack,
    verticals: verticals.map((value) => value * scaleBack),
    horizontals: horizontals.map((value) => value * scaleBack),
  };

  const score =
    scoreGuides(verticals, xBounds.start, xBounds.end, grid.cols, xActivity) +
    scoreGuides(horizontals, yBounds.start, yBounds.end, grid.rows, yActivity);

  return { guide, score };
}

function detectBestGrid(image: HTMLImageElement): DetectionResult {
  const result = Object.entries(GRID_OPTIONS).map(([key, grid]) => {
    const estimate = estimateGuideForGrid(image, grid);
    return {
      gridKey: key,
      guide: estimate.guide,
      score: estimate.score,
    };
  });

  result.sort((a, b) => a.score - b.score);
  const best = result[0];
  const nextBest = result[1] ?? result[0];
  const confidence = clamp((nextBest.score - best.score) / Math.max(1, nextBest.score) + 0.55, 0.2, 0.98);

  return {
    gridKey: best.gridKey,
    guide: normalizeGuide(best.guide, image.width, image.height, GRID_OPTIONS[best.gridKey]),
    confidence,
  };
}

function normalizeGuide(guide: GridGuide, imageWidth: number, imageHeight: number, grid: GridOption): GridGuide {
  const verticalBoundaries = [guide.left, ...guide.verticals, guide.right]
    .map((value) => clamp(value, 0, imageWidth))
    .sort((a, b) => a - b);
  const horizontalBoundaries = [guide.top, ...guide.horizontals, guide.bottom]
    .map((value) => clamp(value, 0, imageHeight))
    .sort((a, b) => a - b);

  for (let i = 1; i < verticalBoundaries.length; i += 1) {
    verticalBoundaries[i] = Math.max(verticalBoundaries[i], verticalBoundaries[i - 1] + MIN_CELL_SIZE);
  }
  for (let i = verticalBoundaries.length - 2; i >= 0; i -= 1) {
    verticalBoundaries[i] = Math.min(verticalBoundaries[i], verticalBoundaries[i + 1] - MIN_CELL_SIZE);
  }

  for (let i = 1; i < horizontalBoundaries.length; i += 1) {
    horizontalBoundaries[i] = Math.max(horizontalBoundaries[i], horizontalBoundaries[i - 1] + MIN_CELL_SIZE);
  }
  for (let i = horizontalBoundaries.length - 2; i >= 0; i -= 1) {
    horizontalBoundaries[i] = Math.min(horizontalBoundaries[i], horizontalBoundaries[i + 1] - MIN_CELL_SIZE);
  }

  const expectedVerticalCount = grid.cols + 1;
  const expectedHorizontalCount = grid.rows + 1;

  while (verticalBoundaries.length < expectedVerticalCount) {
    verticalBoundaries.push(imageWidth);
  }
  while (horizontalBoundaries.length < expectedHorizontalCount) {
    horizontalBoundaries.push(imageHeight);
  }

  return {
    left: clamp(verticalBoundaries[0], 0, imageWidth),
    right: clamp(verticalBoundaries[expectedVerticalCount - 1], 0, imageWidth),
    top: clamp(horizontalBoundaries[0], 0, imageHeight),
    bottom: clamp(horizontalBoundaries[expectedHorizontalCount - 1], 0, imageHeight),
    verticals: verticalBoundaries.slice(1, expectedVerticalCount - 1),
    horizontals: horizontalBoundaries.slice(1, expectedHorizontalCount - 1),
  };
}

function getGuidePolygon(guide: GridGuide, scaleX: number, scaleY: number): string {
  const left = guide.left * scaleX;
  const right = guide.right * scaleX;
  const top = guide.top * scaleY;
  const bottom = guide.bottom * scaleY;
  return `polygon(0% 0%, 0% 100%, ${left}px 100%, ${left}px ${top}px, ${right}px ${top}px, ${right}px ${bottom}px, ${left}px ${bottom}px, ${left}px 100%, 100% 100%, 100% 0%)`;
}

function updateGuideBoundary(
  guide: GridGuide,
  axis: "x" | "y",
  index: number,
  nextValue: number,
  imageInfo: ImageInfo,
  grid: GridOption
): GridGuide {
  const verticalBoundaries = [guide.left, ...guide.verticals, guide.right];
  const horizontalBoundaries = [guide.top, ...guide.horizontals, guide.bottom];

  if (axis === "x") {
    const min = index === 0 ? 0 : verticalBoundaries[index - 1] + MIN_CELL_SIZE;
    const max =
      index === grid.cols
        ? imageInfo.width
        : verticalBoundaries[index + 1] - MIN_CELL_SIZE;
    verticalBoundaries[index] = clamp(nextValue, min, max);
  } else {
    const min = index === 0 ? 0 : horizontalBoundaries[index - 1] + MIN_CELL_SIZE;
    const max =
      index === grid.rows
        ? imageInfo.height
        : horizontalBoundaries[index + 1] - MIN_CELL_SIZE;
    horizontalBoundaries[index] = clamp(nextValue, min, max);
  }

  return normalizeGuide(
    {
      left: verticalBoundaries[0],
      right: verticalBoundaries[verticalBoundaries.length - 1],
      top: horizontalBoundaries[0],
      bottom: horizontalBoundaries[horizontalBoundaries.length - 1],
      verticals: verticalBoundaries.slice(1, -1),
      horizontals: horizontalBoundaries.slice(1, -1),
    },
    imageInfo.width,
    imageInfo.height,
    grid
  );
}

function getCellAdjustmentLimit(cell: CellData) {
  return Math.round(Math.min(160, Math.max(32, Math.min(cell.baseCrop.width, cell.baseCrop.height) * 0.45)));
}

function applyCellAdjustment(baseCrop: CropRect, adjustment: CellAdjustment, imageInfo: ImageInfo): CropRect {
  const x = clamp(baseCrop.x + adjustment.offsetX, 0, imageInfo.width - 1);
  const y = clamp(baseCrop.y + adjustment.offsetY, 0, imageInfo.height - 1);
  const width = clamp(baseCrop.width + adjustment.widthAdjust, 1, imageInfo.width - x);
  const height = clamp(baseCrop.height + adjustment.heightAdjust, 1, imageInfo.height - y);
  return { x, y, width, height };
}

export default function Home() {
  const [gridKey, setGridKey] = useState<string>("9");
  const [exportScale, setExportScale] = useState<string>("2");
  const [imageSrc, setImageSrc] = useState<string | null>(null);
  const [imageEl, setImageEl] = useState<HTMLImageElement | null>(null);
  const [imageInfo, setImageInfo] = useState<ImageInfo>({ width: 0, height: 0, name: "" });
  const [guide, setGuide] = useState<GridGuide | null>(null);
  const [initialGuide, setInitialGuide] = useState<GridGuide | null>(null);
  const [dragState, setDragState] = useState<DragState | null>(null);
  const [selectedCellId, setSelectedCellId] = useState<string | null>(null);
  const [cellAdjustments, setCellAdjustments] = useState<Record<string, CellAdjustment>>({});
  const [isAnalyzing, setIsAnalyzing] = useState<boolean>(false);
  const [detectionConfidence, setDetectionConfidence] = useState<number | null>(null);
  const [isExporting, setIsExporting] = useState<boolean>(false);
  const [previewItems, setPreviewItems] = useState<PreviewItem[]>([]);
  const [isGeneratingPreview, setIsGeneratingPreview] = useState<boolean>(false);
  const [zipDownload, setZipDownload] = useState<ZipDownload | null>(null);
  const [lastGeneratedSignature, setLastGeneratedSignature] = useState<string>("");
  const previewRef = useRef<HTMLDivElement | null>(null);

  const grid = GRID_OPTIONS[gridKey];
  const selectedExportOption: ExportOption =
    EXPORT_OPTIONS.find((option) => option.value === exportScale) ?? EXPORT_OPTIONS[1];
  const safeImageWidth = imageInfo.width || 1;
  const safeImageHeight = imageInfo.height || 1;

  const display = useMemo(() => {
    const ratio = safeImageWidth / safeImageHeight;
    const maxWidth = 760;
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
      scaleX: width / safeImageWidth,
      scaleY: height / safeImageHeight,
    };
  }, [safeImageWidth, safeImageHeight]);

  const cells = useMemo(() => {
    if (!guide) return [];

    const verticalBoundaries = [guide.left, ...guide.verticals, guide.right];
    const horizontalBoundaries = [guide.top, ...guide.horizontals, guide.bottom];
    const nextCells: CellData[] = [];

    for (let row = 0; row < grid.rows; row += 1) {
      for (let col = 0; col < grid.cols; col += 1) {
        const baseCrop = {
          x: verticalBoundaries[col],
          y: horizontalBoundaries[row],
          width: verticalBoundaries[col + 1] - verticalBoundaries[col],
          height: horizontalBoundaries[row + 1] - horizontalBoundaries[row],
        };
        const id = getAdjustmentKey(row, col);
        nextCells.push({
          id,
          index: row * grid.cols + col + 1,
          row,
          col,
          baseCrop,
          crop: applyCellAdjustment(baseCrop, cellAdjustments[id] ?? DEFAULT_CELL_ADJUSTMENT, imageInfo),
        });
      }
    }

    return nextCells;
  }, [cellAdjustments, grid, guide, imageInfo]);

  const selectedCell = useMemo(
    () => cells.find((cell) => cell.id === selectedCellId) ?? cells[0] ?? null,
    [cells, selectedCellId]
  );

  useEffect(() => {
    return () => {
      revokeUrlList(previewItems.map((item) => item.downloadUrl));
      if (zipDownload?.url) URL.revokeObjectURL(zipDownload.url);
    };
  }, [previewItems, zipDownload]);

  useEffect(() => {
    const onMove = (event: MouseEvent | TouchEvent) => {
      if (!dragState) return;
      event.preventDefault();

      const point = pointFromEvent(event);
      const delta =
        dragState.axis === "x"
          ? ((point.x - dragState.startX) / display.width) * imageInfo.width
          : ((point.y - dragState.startY) / display.height) * imageInfo.height;

      setGuide(
        updateGuideBoundary(
          dragState.originGuide,
          dragState.axis,
          dragState.index,
          (dragState.axis === "x"
            ? [dragState.originGuide.left, ...dragState.originGuide.verticals, dragState.originGuide.right][dragState.index]
            : [dragState.originGuide.top, ...dragState.originGuide.horizontals, dragState.originGuide.bottom][dragState.index]) + delta,
          imageInfo,
          grid
        )
      );
    };

    const onEnd = () => setDragState(null);

    window.addEventListener("mousemove", onMove as EventListener, { passive: false });
    window.addEventListener("mouseup", onEnd);
    window.addEventListener("touchmove", onMove as EventListener, { passive: false });
    window.addEventListener("touchend", onEnd);

    return () => {
      window.removeEventListener("mousemove", onMove as EventListener);
      window.removeEventListener("mouseup", onEnd);
      window.removeEventListener("touchmove", onMove as EventListener);
      window.removeEventListener("touchend", onEnd);
    };
  }, [display.height, display.width, dragState, grid, imageInfo]);

  const invalidateOutputs = () => {
    revokeUrlList(previewItems.map((item) => item.downloadUrl));
    setPreviewItems([]);
    setLastGeneratedSignature("");
    if (zipDownload?.url) {
      URL.revokeObjectURL(zipDownload.url);
      setZipDownload(null);
    }
  };

  const analyzeImage = async (img: HTMLImageElement, nextGridKey?: string) => {
    setIsAnalyzing(true);

    try {
      invalidateOutputs();
      if (nextGridKey) {
        const estimated = estimateGuideForGrid(img, GRID_OPTIONS[nextGridKey]);
        const normalizedGuide = normalizeGuide(estimated.guide, img.width, img.height, GRID_OPTIONS[nextGridKey]);
        setGridKey(nextGridKey);
        setGuide(normalizedGuide);
        setInitialGuide(normalizedGuide);
        setDetectionConfidence(null);
      } else {
        const detected = detectBestGrid(img);
        setGridKey(detected.gridKey);
        setGuide(detected.guide);
        setInitialGuide(detected.guide);
        setDetectionConfidence(detected.confidence);
      }

      setCellAdjustments({});
    } finally {
      setIsAnalyzing(false);
    }
  };

  const handleFile = async (file: File | undefined) => {
    if (!file) return;

    const reader = new FileReader();
    reader.onload = () => {
      const src = reader.result as string;
      const img = new window.Image();
      img.onload = async () => {
        setImageSrc(src);
        setImageEl(img);
        setImageInfo({ width: img.width, height: img.height, name: file.name || "image" });
        await analyzeImage(img);
      };
      img.src = src;
    };
    reader.readAsDataURL(file);
  };

  const handleGridChange = async (value: string | null) => {
    if (!value) return;
    if (!imageEl) {
      setGridKey(value);
      return;
    }
    await analyzeImage(imageEl, value);
  };

  const beginBoundaryDrag = (axis: "x" | "y", index: number, event: React.MouseEvent | React.TouchEvent) => {
    if (!guide) return;
    event.preventDefault();
    event.stopPropagation();
    invalidateOutputs();
    const point = pointFromEvent(event.nativeEvent as MouseEvent | TouchEvent);
    setDragState({
      axis,
      index,
      startX: point.x,
      startY: point.y,
      originGuide: guide,
    });
  };

  const resetAdjustments = () => {
    if (!initialGuide) return;
    invalidateOutputs();
    setGuide(initialGuide);
    setCellAdjustments({});
  };

  const rerunDetection = async () => {
    if (!imageEl) return;
    await analyzeImage(imageEl);
  };

  const updateSelectedCellAdjustment = (key: keyof CellAdjustment, rawValue: number) => {
    if (!selectedCell) return;
    const limit = getCellAdjustmentLimit(selectedCell);
    invalidateOutputs();
    setCellAdjustments((current) => ({
      ...current,
      [selectedCell.id]: {
        ...(current[selectedCell.id] ?? DEFAULT_CELL_ADJUSTMENT),
        [key]: clamp(rawValue, -limit, limit),
      },
    }));
  };

  const resetSelectedCell = () => {
    if (!selectedCell) return;
    invalidateOutputs();
    setCellAdjustments((current) => {
      const next = { ...current };
      delete next[selectedCell.id];
      return next;
    });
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
            Math.round(cell.crop.width * selectedExportOption.multiplier),
            Math.round(cell.crop.height * selectedExportOption.multiplier)
          );

          return {
            ...cell,
            previewUrl: createPreviewDataUrl(imageEl, cell.crop, PREVIEW_SIZE, PREVIEW_SIZE),
            downloadUrl: URL.createObjectURL(blob),
            fileName: `${baseName(imageInfo.name)}_${grid.rows}x${grid.cols}_${String(cell.index).padStart(2, "0")}_${selectedExportOption.multiplier}x.png`,
          };
        })
      );

      setPreviewItems(nextItems);
      setLastGeneratedSignature(
        cells
          .map((cell) => `${cell.id}:${cell.crop.x},${cell.crop.y},${cell.crop.width},${cell.crop.height}`)
          .join("|")
      );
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
          Math.round(cell.crop.width * selectedExportOption.multiplier),
          Math.round(cell.crop.height * selectedExportOption.multiplier)
        );
        zip.file(
          `${baseName(imageInfo.name)}_${grid.rows}x${grid.cols}_${String(cell.index).padStart(2, "0")}_${selectedExportOption.multiplier}x.png`,
          blob
        );
      }

      const zipBlob = await zip.generateAsync({ type: "blob" });
      if (zipDownload?.url) URL.revokeObjectURL(zipDownload.url);
      setZipDownload({
        url: URL.createObjectURL(zipBlob),
        fileName: `${baseName(imageInfo.name)}_${grid.rows}x${grid.cols}_${selectedExportOption.multiplier}x_slices.zip`,
      });
    } finally {
      setIsExporting(false);
    }
  };

  const displayGuide = useMemo(() => {
    if (!guide) return null;

    return {
      left: guide.left * display.scaleX,
      right: guide.right * display.scaleX,
      top: guide.top * display.scaleY,
      bottom: guide.bottom * display.scaleY,
      verticals: guide.verticals.map((value) => value * display.scaleX),
      horizontals: guide.horizontals.map((value) => value * display.scaleY),
    };
  }, [display.scaleX, display.scaleY, guide]);

  const guideBounds = useMemo(() => (guide ? getGuideBounds(guide) : null), [guide]);
  const selectedCellLimit = selectedCell ? getCellAdjustmentLimit(selectedCell) : 0;
  const selectedAdjustment = selectedCell
    ? cellAdjustments[selectedCell.id] ?? DEFAULT_CELL_ADJUSTMENT
    : DEFAULT_CELL_ADJUSTMENT;
  const exportDescription = selectedCell
    ? `${Math.round(selectedCell.crop.width * selectedExportOption.multiplier)} × ${Math.round(
        selectedCell.crop.height * selectedExportOption.multiplier
      )}`
    : "等待选择单格";
  const currentSignature = useMemo(
    () =>
      cells
        .map((cell) => `${cell.id}:${cell.crop.x},${cell.crop.y},${cell.crop.width},${cell.crop.height}`)
        .join("|"),
    [cells]
  );
  const previewIsStale = Boolean(previewItems.length) && currentSignature !== lastGeneratedSignature;

  return (
    <div className="min-h-screen bg-[radial-gradient(circle_at_top_left,_#fff7ed,_transparent_35%),linear-gradient(180deg,_#fffbf5_0%,_#f8fafc_100%)] p-6">
      <div className="mx-auto max-w-7xl space-y-6">
        <motion.div
          initial={{ opacity: 0, y: 12 }}
          animate={{ opacity: 1, y: 0 }}
          className="grid gap-6 lg:grid-cols-[410px_1fr]"
        >
          <Card className="rounded-3xl border-0 bg-white/90 shadow-[0_20px_60px_rgba(15,23,42,0.08)] backdrop-blur">
            <CardHeader>
              <CardTitle className="flex items-center gap-2 text-2xl text-slate-900">
                <Scissors className="h-6 w-6 text-amber-600" />
                宫格图片提取器 Pro
              </CardTitle>
            </CardHeader>
            <CardContent className="space-y-6">
              <div className="space-y-2">
                <Label>上传图片</Label>
                <label className="flex cursor-pointer flex-col items-center justify-center rounded-3xl border border-dashed border-amber-200 bg-gradient-to-br from-amber-50 to-white p-6 text-center transition hover:border-amber-300 hover:bg-amber-50/80">
                  <ImageIcon className="mb-3 h-8 w-8 text-amber-600" />
                  <span className="text-sm font-medium text-slate-800">点击选择宫格图片</span>
                  <span className="mt-1 text-xs text-slate-500">
                    支持 JPG / PNG / WEBP，上传后自动识别宫格布局与分割位置
                  </span>
                  <Input
                    type="file"
                    accept="image/*"
                    className="hidden"
                    onChange={(e) => void handleFile(e.target.files?.[0])}
                  />
                </label>
              </div>

              <div className="space-y-2">
                <Label>选择宫格</Label>
                <Select value={gridKey} onValueChange={(value) => void handleGridChange(value)}>
                  <SelectTrigger className="rounded-2xl bg-white">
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
                <div className="flex items-center gap-2 text-xs text-slate-500">
                  <Sparkles className="h-3.5 w-3.5 text-amber-600" />
                  {detectionConfidence
                    ? `当前为自动识别结果，可信度 ${Math.round(detectionConfidence * 100)}%`
                    : "也可以手动切换宫格类型，系统会基于当前图片重新估算分割线"}
                </div>
              </div>

              <div className="space-y-2">
                <Label>导出清晰度</Label>
                <Select
                  value={exportScale}
                  onValueChange={(value) => {
                    if (!value) return;
                    invalidateOutputs();
                    setExportScale(value);
                  }}
                >
                  <SelectTrigger className="rounded-2xl bg-white">
                    <SelectValue />
                  </SelectTrigger>
                  <SelectContent>
                    {EXPORT_OPTIONS.map((option) => (
                      <SelectItem key={option.value} value={option.value}>
                        {option.label}
                      </SelectItem>
                    ))}
                  </SelectContent>
                </Select>
                <div className="text-xs text-slate-500">
                  使用无损 PNG 导出，放大时采用高质量重采样，输出更大的单格图片
                </div>
              </div>

              <div className="grid gap-3 sm:grid-cols-2">
                <div className="rounded-3xl bg-slate-50 p-4">
                  <div className="mb-2 flex items-center gap-2 text-sm font-medium text-slate-700">
                    <BoxSelect className="h-4 w-4" /> 原图尺寸
                  </div>
                  <div className="text-lg font-semibold text-slate-900">
                    {imageInfo.width ? `${imageInfo.width} × ${imageInfo.height}` : "等待上传"}
                  </div>
                  <div className="mt-1 text-xs text-slate-500">自动读取图片宽高并按比例显示</div>
                </div>
                <div className="rounded-3xl bg-slate-50 p-4">
                  <div className="mb-2 flex items-center gap-2 text-sm font-medium text-slate-700">
                    <Crop className="h-4 w-4" /> 识别范围
                  </div>
                  <div className="text-lg font-semibold text-slate-900">
                    {guideBounds ? `${Math.round(guideBounds.width)} × ${Math.round(guideBounds.height)}` : "等待识别"}
                  </div>
                  <div className="mt-1 text-xs text-slate-500">支持拖动每条分割线和外边界</div>
                </div>
              </div>

              <div className="rounded-3xl bg-slate-50 p-4">
                <div className="mb-2 flex items-center gap-2 text-sm font-medium text-slate-700">
                  <Sparkles className="h-4 w-4" /> 当前导出单格尺寸
                </div>
                <div className="text-lg font-semibold text-slate-900">{exportDescription}</div>
                <div className="mt-1 text-xs text-slate-500">
                  以当前选中单格为例，下载单图和 ZIP 都会按这个尺寸导出
                </div>
              </div>

              <div className="rounded-3xl bg-slate-950 p-4 text-sm text-slate-200">
                <div className="mb-2 flex items-center gap-2 font-medium text-white">
                  <Move className="h-4 w-4 text-amber-400" /> 操作说明
                </div>
                <p>上传后会自动识别宫格数量、边界与分割线。</p>
                <p className="mt-1">拖动预览中的竖线、横线或外框，可快速修正自动识别结果。</p>
                <p className="mt-1">点选任意单格后，还能单独微调该块的偏移与尺寸，不影响其他格子。</p>
              </div>

              <div className="rounded-3xl border border-slate-200 bg-white p-4">
                <div className="mb-3 flex items-center gap-2 text-sm font-medium text-slate-800">
                  <SlidersHorizontal className="h-4 w-4 text-amber-600" />
                  单格微调
                </div>
                {!selectedCell ? (
                  <div className="text-sm text-slate-500">上传图片后，点击右侧任意单格进行单独微调。</div>
                ) : (
                  <div className="space-y-4">
                    <div className="flex items-center justify-between gap-3 rounded-2xl bg-amber-50 px-3 py-2 text-sm">
                      <span className="font-medium text-slate-900">
                        第 {selectedCell.index} 块 · 第 {selectedCell.row + 1} 行 第 {selectedCell.col + 1} 列
                      </span>
                      <Button type="button" variant="outline" className="rounded-xl" onClick={resetSelectedCell}>
                        重置单格
                      </Button>
                    </div>

                    {[
                      { key: "offsetX", label: "左右偏移", value: selectedAdjustment.offsetX },
                      { key: "offsetY", label: "上下偏移", value: selectedAdjustment.offsetY },
                      { key: "widthAdjust", label: "宽度增减", value: selectedAdjustment.widthAdjust },
                      { key: "heightAdjust", label: "高度增减", value: selectedAdjustment.heightAdjust },
                    ].map((item) => (
                      <div key={item.key} className="space-y-2">
                        <div className="flex items-center justify-between text-sm">
                          <span className="text-slate-700">{item.label}</span>
                          <span className="font-medium text-slate-900">{Math.round(item.value)} px</span>
                        </div>
                        <input
                          type="range"
                          min={-selectedCellLimit}
                          max={selectedCellLimit}
                          step={1}
                          value={item.value}
                          onChange={(event) =>
                            updateSelectedCellAdjustment(
                              item.key as keyof CellAdjustment,
                              Number(event.target.value)
                            )
                          }
                          className="h-2 w-full cursor-pointer appearance-none rounded-full bg-slate-200 accent-amber-600"
                        />
                      </div>
                    ))}
                  </div>
                )}
              </div>

              <div className="grid gap-3 sm:grid-cols-2">
                <Button
                  type="button"
                  variant="outline"
                  className="rounded-2xl"
                  onClick={resetAdjustments}
                  disabled={!imageSrc || !guide}
                >
                  <RotateCcw className="mr-2 h-4 w-4" /> 恢复识别结果
                </Button>
                <Button
                  type="button"
                  variant="outline"
                  className="rounded-2xl"
                  onClick={() => void rerunDetection()}
                  disabled={!imageSrc || isAnalyzing}
                >
                  <ScanSearch className="mr-2 h-4 w-4" /> {isAnalyzing ? "识别中..." : "重新自动识别"}
                </Button>
              </div>

              <div className="flex gap-3">
                <Button
                  type="button"
                  className="flex-1 rounded-2xl bg-slate-900 text-white hover:bg-slate-800"
                  onClick={generatePreview}
                  disabled={!imageSrc || !cells.length || isGeneratingPreview}
                >
                  <Scissors className="mr-2 h-4 w-4" /> {isGeneratingPreview ? "生成中..." : "生成切割预览"}
                </Button>
                <Button
                  type="button"
                  className="flex-1 rounded-2xl bg-amber-500 text-slate-950 hover:bg-amber-400"
                  onClick={prepareZipDownload}
                  disabled={!imageSrc || isExporting || !cells.length}
                >
                  <Download className="mr-2 h-4 w-4" /> {isExporting ? "生成 ZIP 中..." : "生成 ZIP"}
                </Button>
              </div>

              {zipDownload && (
                <a
                  href={zipDownload.url}
                  download={zipDownload.fileName}
                  className="flex items-center justify-center gap-2 rounded-2xl border border-slate-200 bg-white px-4 py-3 text-sm font-medium text-slate-900 transition hover:bg-slate-50"
                >
                  <LinkIcon className="h-4 w-4" /> 点击下载 ZIP
                </a>
              )}
            </CardContent>
          </Card>

          <div className="space-y-6">
            <Card className="rounded-3xl border-0 bg-white/92 shadow-[0_20px_60px_rgba(15,23,42,0.08)]">
              <CardHeader>
                <div className="flex items-center justify-between gap-4">
                  <CardTitle>自动识别与分割校准</CardTitle>
                  {imageSrc && (
                    <Badge variant="secondary" className="rounded-full px-3 py-1">
                      {grid.rows} × {grid.cols} · 共 {grid.rows * grid.cols} 块
                    </Badge>
                  )}
                </div>
              </CardHeader>
              <CardContent>
                {!imageSrc || !guide || !displayGuide ? (
                  <div className="flex h-[560px] items-center justify-center rounded-3xl border border-dashed border-slate-300 bg-white text-slate-500">
                    上传图片后将自动识别宫格，并生成可拖动的边界和分割线
                  </div>
                ) : (
                  <div className="flex justify-center">
                    <div
                      ref={previewRef}
                      className="relative overflow-hidden rounded-3xl border border-slate-200 bg-slate-100 shadow-inner select-none touch-none"
                      style={{ width: display.width, height: display.height }}
                    >
                      <Image
                        src={imageSrc}
                        alt="preview"
                        width={display.width}
                        height={display.height}
                        unoptimized
                        draggable={false}
                        className="pointer-events-none absolute inset-0 h-full w-full object-fill"
                      />

                      <div
                        className="absolute inset-0 bg-slate-950/42"
                        style={{ clipPath: getGuidePolygon(guide, display.scaleX, display.scaleY) }}
                      />

                      <div
                        className="absolute border-2 border-white shadow-[0_0_0_1px_rgba(251,191,36,0.5)]"
                        style={{
                          left: displayGuide.left,
                          top: displayGuide.top,
                          width: displayGuide.right - displayGuide.left,
                          height: displayGuide.bottom - displayGuide.top,
                        }}
                      >
                        {cells.map((cell) => {
                          const isSelected = cell.id === selectedCell?.id;
                          return (
                            <button
                              key={cell.id}
                              type="button"
                              className={`absolute border transition ${
                                isSelected
                                  ? "border-amber-300 bg-amber-300/18 shadow-[inset_0_0_0_1px_rgba(251,191,36,0.8)]"
                                  : "border-white/55 bg-white/6 hover:bg-white/12"
                              }`}
                              style={{
                                left: (cell.baseCrop.x - guide.left) * display.scaleX,
                                top: (cell.baseCrop.y - guide.top) * display.scaleY,
                                width: cell.baseCrop.width * display.scaleX,
                                height: cell.baseCrop.height * display.scaleY,
                              }}
                              onClick={() => setSelectedCellId(cell.id)}
                            >
                              <span className="absolute left-2 top-2 rounded-full bg-slate-950/70 px-2 py-0.5 text-[11px] font-medium text-white">
                                {cell.index}
                              </span>
                            </button>
                          );
                        })}

                        {[displayGuide.left, ...displayGuide.verticals, displayGuide.right].map((value, index) => (
                          <div
                            key={`vx-${index}`}
                            className="absolute top-0 bottom-0"
                            style={{ left: value - displayGuide.left }}
                          >
                            <div className="absolute top-0 bottom-0 left-1/2 w-px -translate-x-1/2 bg-amber-300/95" />
                            <button
                              type="button"
                              className="absolute left-1/2 top-1/2 h-10 w-4 -translate-x-1/2 -translate-y-1/2 rounded-full border border-white/80 bg-slate-900/80"
                              onMouseDown={(event) => beginBoundaryDrag("x", index, event)}
                              onTouchStart={(event) => beginBoundaryDrag("x", index, event)}
                            />
                          </div>
                        ))}

                        {[displayGuide.top, ...displayGuide.horizontals, displayGuide.bottom].map((value, index) => (
                          <div
                            key={`hy-${index}`}
                            className="absolute left-0 right-0"
                            style={{ top: value - displayGuide.top }}
                          >
                            <div className="absolute left-0 right-0 top-1/2 h-px -translate-y-1/2 bg-amber-300/95" />
                            <button
                              type="button"
                              className="absolute left-1/2 top-1/2 h-4 w-10 -translate-x-1/2 -translate-y-1/2 rounded-full border border-white/80 bg-slate-900/80"
                              onMouseDown={(event) => beginBoundaryDrag("y", index, event)}
                              onTouchStart={(event) => beginBoundaryDrag("y", index, event)}
                            />
                          </div>
                        ))}
                      </div>
                    </div>
                  </div>
                )}
              </CardContent>
            </Card>

            <Card className="rounded-3xl border-0 bg-white/92 shadow-[0_20px_60px_rgba(15,23,42,0.08)]">
              <CardHeader>
                <div className="flex items-center justify-between gap-4">
                  <CardTitle>切割结果预览</CardTitle>
                  {selectedCell && (
                    <div className="text-sm text-slate-500">
                      当前选中第 <span className="font-semibold text-slate-900">{selectedCell.index}</span> 块
                    </div>
                  )}
                </div>
              </CardHeader>
              <CardContent>
                {!imageSrc || !guide ? (
                  <div className="text-sm text-slate-500">上传图片后可生成切割结果预览。</div>
                ) : !previewItems.length ? (
                  <div className="rounded-3xl border border-dashed border-slate-300 bg-slate-50 p-6 text-sm text-slate-500">
                    已支持自动识别与单格微调。确认分割位置后，点击“生成切割预览”查看最终导出效果。
                  </div>
                ) : (
                  <div className="space-y-4">
                    {previewIsStale && (
                      <div className="rounded-2xl border border-amber-200 bg-amber-50 px-4 py-3 text-sm text-amber-900">
                        当前预览已过期，请重新生成切割预览后再导出。
                      </div>
                    )}
                    <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
                      {previewItems.map((cell) => (
                        <motion.div
                          key={cell.index}
                          initial={{ opacity: 0, y: 8 }}
                          animate={{ opacity: 1, y: 0 }}
                          className="overflow-hidden rounded-3xl border border-slate-200 bg-white p-3 shadow-sm"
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
                          <div className="overflow-hidden rounded-2xl bg-slate-100">
                            <Image
                              src={cell.previewUrl}
                              alt={`第 ${cell.index} 块预览`}
                              width={PREVIEW_SIZE}
                              height={PREVIEW_SIZE}
                              unoptimized
                              className="aspect-square h-full w-full object-cover"
                            />
                          </div>
                          <div className="mt-2 text-xs text-slate-500">
                            行 {cell.row + 1} · 列 {cell.col + 1} · {Math.round(cell.crop.width)} × {Math.round(cell.crop.height)}
                          </div>
                        </motion.div>
                      ))}
                    </div>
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
