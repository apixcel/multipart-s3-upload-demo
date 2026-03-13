import cors from "cors";
import dotenv from "dotenv";
import express, { Request, Response } from "express";
import path from "path";
import { randomUUID } from "crypto";
import {
  AbortMultipartUploadCommand,
  CompleteMultipartUploadCommand,
  CreateMultipartUploadCommand,
  PutObjectCommand,
  S3Client,
  UploadPartCommand
} from "@aws-sdk/client-s3";
import { getSignedUrl } from "@aws-sdk/s3-request-presigner";

dotenv.config();

const app = express();
const appPort = Number(process.env.APP_PORT ?? 3000);
const appOrigin = process.env.APP_ORIGIN ?? `http://localhost:${appPort}`;
const awsRegion = process.env.AWS_REGION ?? "us-east-1";
const awsBucketName = process.env.AWS_BUCKET_NAME ?? "";
const s3Endpoint = process.env.AWS_S3_ENDPOINT?.trim();
const s3ForcePathStyle = process.env.AWS_S3_FORCE_PATH_STYLE !== "false";

const s3Client = new S3Client({
  region: awsRegion,
  endpoint: s3Endpoint || undefined,
  forcePathStyle: Boolean(s3Endpoint) && s3ForcePathStyle,
  credentials: {
    accessKeyId: process.env.AWS_ACCESS_KEY_ID ?? "",
    secretAccessKey: process.env.AWS_SECRET_ACCESS_KEY ?? ""
  }
});

const corsOptions = {
  origin: "http://localhost:3000",
  methods: ["GET", "POST", "OPTIONS"],
  allowedHeaders: ["Content-Type"],
};

app.use(cors(corsOptions));


app.use(express.json());

app.get("/api/health", (request: Request, response: Response) => {
  response.json({
    success: true,
    message: "Server is healthy"
  });
});

app.post("/api/s3/presign", async (request: Request, response: Response) => {
  try {
    const fileName = typeof request.body?.fileName === "string" ? request.body.fileName : "file";

    const fileType = typeof request.body?.fileType === "string" ? request.body.fileType : "application/octet-stream";
    const key = buildObjectKey(fileName);

    const command = new PutObjectCommand({
      Bucket: awsBucketName,
      Key: key,
      ContentType: fileType
    });

    const uploadUrl = await getSignedUrl(s3Client, command, { expiresIn: 3600 });

    response.json({
      success: true,
      uploadUrl,
      key,
      fileUrl: buildFileUrl(key)
    });
  } catch (error) {
    console.error("Failed to create presigned upload URL:", error);
    response.status(500).json({
      success: false,
      error: "Failed to create presigned upload URL."
    });
  }
});

app.post("/api/s3/multipart/start", async (request: Request, response: Response) => {
  try {
    const fileName = typeof request.body?.fileName === "string" ? request.body.fileName : "file";
    const fileType = typeof request.body?.fileType === "string" ? request.body.fileType : "application/octet-stream";
    const key = buildObjectKey(fileName);

    const command = new CreateMultipartUploadCommand({
      Bucket: awsBucketName,
      Key: key,
      ContentType: fileType
    });

    const result = await s3Client.send(command);

    if (!result.UploadId) {
      throw new Error("S3 did not return an upload ID.");
    }

    response.json({
      success: true,
      uploadId: result.UploadId,
      key,
      fileUrl: buildFileUrl(key)
    });
  } catch (error) {
    console.error("Failed to create multipart upload:", error);
    response.status(500).json({
      success: false,
      error: "Failed to create multipart upload."
    });
  }
});

app.post("/api/s3/multipart/presign-part", async (request: Request, response: Response) => {
  try {
    const key = getRequiredString(request.body?.key);
    const uploadId = getRequiredString(request.body?.uploadId);
    const partNumber = getPartNumber(request.body?.partNumber);

    const command = new UploadPartCommand({
      Bucket: awsBucketName,
      Key: key,
      UploadId: uploadId,
      PartNumber: partNumber
    });

    const uploadUrl = await getSignedUrl(s3Client, command, { expiresIn: 3600 });

    response.json({
      success: true,
      uploadUrl,
      partNumber
    });
  } catch (error) {
    console.error("Failed to create multipart part URL:", error);
    response.status(400).json({
      success: false,
      error: error instanceof Error ? error.message : "Failed to create multipart part URL."
    });
  }
});

app.post("/api/s3/multipart/complete", async (request: Request, response: Response) => {
  try {
    const key = getRequiredString(request.body?.key);
    const uploadId = getRequiredString(request.body?.uploadId);
    const parts = getCompletedParts(request.body?.parts);

    await s3Client.send(
      new CompleteMultipartUploadCommand({
        Bucket: awsBucketName,
        Key: key,
        UploadId: uploadId,
        MultipartUpload: {
          Parts: parts
        }
      })
    );

    response.json({
      success: true,
      key,
      fileUrl: buildFileUrl(key)
    });
  } catch (error) {
    console.error("Failed to complete multipart upload:", error);
    response.status(400).json({
      success: false,
      error: error instanceof Error ? error.message : "Failed to complete multipart upload."
    });
  }
});

app.post("/api/s3/multipart/abort", async (request: Request, response: Response) => {
  try {
    const key = getRequiredString(request.body?.key);
    const uploadId = getRequiredString(request.body?.uploadId);

    await s3Client.send(
      new AbortMultipartUploadCommand({
        Bucket: awsBucketName,
        Key: key,
        UploadId: uploadId
      })
    );

    response.json({ success: true });
  } catch (error) {
    console.error("Failed to abort multipart upload:", error);
    response.status(400).json({
      success: false,
      error: error instanceof Error ? error.message : "Failed to abort multipart upload."
    });
  }
});

app.listen(appPort, () => {
  console.log(`Server running at ${appPort} with CORS allowed for ${appOrigin}`);
});

function safeFileName(fileName: string): string {
  const normalized = path.basename(fileName).replace(/[^a-zA-Z0-9._-]+/g, "-");
  return normalized || "file";
}

function buildObjectKey(fileName: string): string {
  return `uploads/${Date.now()}-${randomUUID().slice(0, 8)}-${safeFileName(fileName)}`;
}

function getRequiredString(value: unknown): string {
  if (typeof value !== "string" || !value.trim()) {
    throw new Error("A required string value is missing.");
  }

  return value.trim();
}

function getPartNumber(value: unknown): number {
  if (!Number.isInteger(value) || Number(value) < 1 || Number(value) > 10000) {
    throw new Error("partNumber must be an integer between 1 and 10000.");
  }

  return Number(value);
}

function getCompletedParts(value: unknown): Array<{ ETag: string; PartNumber: number }> {
  if (!Array.isArray(value) || value.length === 0) {
    throw new Error("parts must be a non-empty array.");
  }

  const parts = value.map((part) => {
    const partNumber = getPartNumber(part?.partNumber);
    const eTag = getRequiredString(part?.eTag);

    return {
      ETag: eTag,
      PartNumber: partNumber
    };
  });

  return parts.sort((left, right) => left.PartNumber - right.PartNumber);
}

function buildFileUrl(key: string): string {
  const encodedKey = key.split("/").map(encodeURIComponent).join("/");

  if (s3Endpoint) {
    const normalizedEndpoint = s3Endpoint.replace(/\/+$/, "");
    return s3ForcePathStyle
      ? `${normalizedEndpoint}/${awsBucketName}/${encodedKey}`
      : `${normalizedEndpoint}/${encodedKey}`;
  }

  return awsRegion === "us-east-1"
    ? `https://${awsBucketName}.s3.amazonaws.com/${encodedKey}`
    : `https://${awsBucketName}.s3.${awsRegion}.amazonaws.com/${encodedKey}`;
}
