import { ChangeEvent, useState } from "react";

type UploadResult = {
  key: string;
  fileUrl: string;
};

type UploadedPart = {
  partNumber: number;
  eTag: string;
};

const API_BASE_URL = "http://localhost:5001";
const MULTIPART_THRESHOLD = 100 * 1024 * 1024;
const CHUNK_SIZE = 10 * 1024 * 1024;

export default function App(): JSX.Element {
  const [selectedFile, setSelectedFile] = useState<File | null>(null);
  const [isUploading, setIsUploading] = useState(false);
  const [progress, setProgress] = useState(0);
  const [message, setMessage] = useState("Pick a video and upload it directly to S3.");
  const [uploadedFile, setUploadedFile] = useState<UploadResult | null>(null);

  async function handleUpload(): Promise<void> {
    if (!selectedFile || isUploading) {
      return;
    }

    setIsUploading(true);
    setProgress(0);
    setUploadedFile(null);
    setMessage("Preparing upload...");

    try {
      const result = await uploadFile(selectedFile, setProgress, setMessage);
      setUploadedFile(result);
      setMessage("Upload completed successfully.");
    } catch (error) {
      setMessage(error instanceof Error ? error.message : "Upload failed.");
    } finally {
      setIsUploading(false);
    }
  }

  function handleFileChange(event: ChangeEvent<HTMLInputElement>): void {
    setSelectedFile(event.target.files?.[0] ?? null);
    setProgress(0);
    setUploadedFile(null);
    setMessage("Pick a video and upload it directly to S3.");
  }

  return (
    <main className="page">
      <section className="panel">
        <p className="eyebrow">React + Vite + TypeScript</p>
        <h1>Multipart S3 Upload Demo</h1>
        <p className="lede">
          Files smaller than 100 MB use a single presigned PUT. Larger files switch to multipart upload with
          parallel chunk uploads.
        </p>

        <label className="picker">
          <span>Select video</span>
          <input type="file" accept="video/*" onChange={handleFileChange} />
        </label>

        <div className="meta">
          <div>
            <strong>Name:</strong> {selectedFile?.name ?? "No file selected"}
          </div>
          <div>
            <strong>Size:</strong> {selectedFile ? formatBytes(selectedFile.size) : "-"}
          </div>
          <div>
            <strong>Mode:</strong> {selectedFile ? (selectedFile.size < MULTIPART_THRESHOLD ? "Single PUT" : "Multipart") : "-"}
          </div>
        </div>

        <button className="uploadButton" type="button" disabled={!selectedFile || isUploading} onClick={handleUpload}>
          {isUploading ? "Uploading..." : "Start Upload"}
        </button>

        <div className="progressShell" aria-hidden="true">
          <div className="progressBar" style={{ width: `${progress}%` }} />
        </div>

        <div className="statusRow">
          <span>{progress}%</span>
          <span>{message}</span>
        </div>

        {uploadedFile ? (
          <div className="result">
            <p>
              <strong>S3 key:</strong> {uploadedFile.key}
            </p>
            <p>
              <strong>File URL:</strong>{" "}
              <a href={uploadedFile.fileUrl} target="_blank" rel="noreferrer">
                Open uploaded file
              </a>
            </p>
          </div>
        ) : null}
      </section>
    </main>
  );
}

async function uploadFile(
  file: File,
  onProgress: (progress: number) => void,
  onStatus: (message: string) => void
): Promise<UploadResult> {
  if (file.size < MULTIPART_THRESHOLD) {
    return uploadSmallFile(file, onProgress, onStatus);
  }

  return uploadLargeFile(file, onProgress, onStatus);
}

async function uploadSmallFile(
  file: File,
  onProgress: (progress: number) => void,
  onStatus: (message: string) => void
): Promise<UploadResult> {
  onStatus("Requesting presigned upload URL...");

  const response = await fetch(`${API_BASE_URL}/api/s3/presign`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json"
    },
    body: JSON.stringify({
      fileName: file.name,
      fileType: file.type || "application/octet-stream"
    })
  });

  const result = await response.json();

  if (!result.success) {
    console.log(result)
    throw new Error(result.error || "Failed to create upload URL.");
  }

  onStatus("Uploading file directly to S3...");

  const uploadResponse = await fetch(result.uploadUrl, {
    method: "PUT",
    headers: {
      "Content-Type": file.type || "application/octet-stream"
    },
    body: file
  });

  if (!uploadResponse.ok) {
    throw new Error("Failed to upload file.");
  }

  onProgress(100);

  return {
    key: result.key,
    fileUrl: result.fileUrl
  };
}

async function uploadLargeFile(
  file: File,
  onProgress: (progress: number) => void,
  onStatus: (message: string) => void
): Promise<UploadResult> {
  onStatus("Starting multipart upload...");

  const startResponse = await fetch(`${API_BASE_URL}/api/s3/multipart/start`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json"
    },
    body: JSON.stringify({
      fileName: file.name,
      fileType: file.type || "application/octet-stream"
    })
  });

  const startResult = await startResponse.json();

  if (!startResult.success) {
    throw new Error(startResult.error || "Failed to start multipart upload.");
  }

  const partCount = Math.ceil(file.size / CHUNK_SIZE);
  let completedParts = 0;

  try {
    onStatus(`Uploading ${partCount} parts to S3...`);

    const uploadedParts = await Promise.all(
      Array.from({ length: partCount }, async (_, index) => {
        const partNumber = index + 1;
        const start = index * CHUNK_SIZE;
        const end = Math.min(file.size, start + CHUNK_SIZE);
        const chunk = file.slice(start, end);

        const presignResponse = await fetch(`${API_BASE_URL}/api/s3/multipart/presign-part`, {
          method: "POST",
          headers: {
            "Content-Type": "application/json"
          },
          body: JSON.stringify({
            key: startResult.key,
            uploadId: startResult.uploadId,
            partNumber
          })
        });

        const presignResult = await presignResponse.json();

        if (!presignResult.success) {
          throw new Error(presignResult.error || `Failed to presign part ${partNumber}.`);
        }

        const uploadResponse = await fetch(presignResult.uploadUrl, {
          method: "PUT",
          body: chunk
        });

        if (!uploadResponse.ok) {
          throw new Error(`Failed to upload part ${partNumber}.`);
        }

        const eTag = uploadResponse.headers.get("ETag");

        if (!eTag) {
          throw new Error(`Missing ETag for part ${partNumber}.`);
        }

        completedParts += 1;
        onProgress(Math.round((completedParts / partCount) * 100));

        return {
          partNumber,
          eTag
        } satisfies UploadedPart;
      })
    );

    onStatus("Completing multipart upload...");

    const completeResponse = await fetch(`${API_BASE_URL}/api/s3/multipart/complete`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json"
      },
      body: JSON.stringify({
        key: startResult.key,
        uploadId: startResult.uploadId,
        parts: uploadedParts
      })
    });

    const completeResult = await completeResponse.json();

    if (!completeResult.success) {
      throw new Error(completeResult.error || "Failed to complete multipart upload.");
    }

    onProgress(100);

    return {
      key: completeResult.key,
      fileUrl: completeResult.fileUrl
    };
  } catch (error) {
    onStatus("Upload failed, aborting multipart session...");

    await fetch(`${API_BASE_URL}/api/s3/multipart/abort`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json"
      },
      body: JSON.stringify({
        key: startResult.key,
        uploadId: startResult.uploadId
      })
    });

    throw error;
  }
}

function formatBytes(bytes: number): string {
  const units = ["B", "KB", "MB", "GB", "TB"];
  let value = bytes;
  let unitIndex = 0;

  while (value >= 1024 && unitIndex < units.length - 1) {
    value /= 1024;
    unitIndex += 1;
  }

  return `${value.toFixed(unitIndex === 0 ? 0 : 1)} ${units[unitIndex]}`;
}
