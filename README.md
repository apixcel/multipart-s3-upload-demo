# S3 Direct Upload Test API

Minimal TypeScript Express API for generating presigned upload URLs so the file uploads directly from the client to S3. It now supports both single-request uploads and multipart uploads for large files.

## Stack

- Node.js
- Express
- TypeScript
- AWS SDK v3
- Postman for testing
- Yarn 4 configured with `nodeLinker: node-modules`

## Project Structure

```text
project-root/
  package.json
  tsconfig.json
  .env.example
  src/
    server.ts
  README.md
```

## Setup

1. Install dependencies.

```bash
yarn install
```

If you prefer npm, this project also works with:

```bash
npm install
```

2. Copy the example environment file.

```bash
cp .env.example .env
```

3. Fill in these values in `.env`.

```env
AWS_REGION=us-east-1
AWS_ACCESS_KEY_ID=your-access-key-id
AWS_SECRET_ACCESS_KEY=your-secret-access-key
AWS_BUCKET_NAME=your-bucket-name
AWS_S3_ENDPOINT=
AWS_S3_FORCE_PATH_STYLE=true
APP_PORT=3000
APP_ORIGIN=http://localhost:3000
MAX_FILE_SIZE=104857600
```

4. Start the app in development mode.

```bash
yarn dev
```

5. Test the API from Postman.

If you are using an S3-compatible provider such as IONOS instead of AWS S3, also set:

```env
AWS_S3_ENDPOINT=https://s3.eu-central-3.ionoscloud.com
AWS_S3_FORCE_PATH_STYLE=true
```

That prevents the SDK from trying to resolve an AWS hostname like `your-bucket.s3.amazonaws.com`.

## Scripts

- `yarn dev`: run the TypeScript server with reload
- `yarn build`: compile TypeScript to `dist/`
- `yarn start`: run the built server

## API Flow

### Small Files

1. Client calls `POST /api/s3/presign` with `fileName` and optional `fileType`.
2. Express generates a presigned PUT URL.
3. Client uploads the file directly to S3 with `PUT` using that URL.
4. The backend never receives the file bytes.

### Large Files

1. Client calls `POST /api/s3/multipart/start`.
2. Express creates an S3 multipart upload and returns `uploadId` plus the final object `key`.
3. Client splits the file into chunks and calls `POST /api/s3/multipart/presign-part` for each part.
4. Client uploads parts directly to S3 in parallel using the returned URLs.
5. Client sends each uploaded part's `ETag` and `partNumber` to `POST /api/s3/multipart/complete`.
6. If something fails, client can call `POST /api/s3/multipart/abort`.

## Postman Test

Request:

- Method: `POST`
- URL: `http://localhost:3000/api/s3/presign`
- Header: `Content-Type: application/json`
- Body:

```json
{
  "fileName": "my-video.mov",
  "fileType": "video/quicktime"
}
```

Example success response:

```json
{
  "success": true,
  "uploadUrl": "https://...",
  "key": "uploads/2026/03/1741820000000-ab12cd34-my-video.mov",
  "fileUrl": "https://..."
}
```

Notes:

- No file bytes go through the backend.
- This is test code, so validation is intentionally minimal.
- The original filename is kept in the S3 object key with a random prefix to avoid collisions.
- For S3-compatible providers, set `AWS_S3_ENDPOINT` and usually keep `AWS_S3_FORCE_PATH_STYLE=true`.

## Multipart Endpoints

### `POST /api/s3/multipart/start`

Request:

```json
{
  "fileName": "large-video.mp4",
  "fileType": "video/mp4"
}
```

Response:

```json
{
  "success": true,
  "uploadId": "example-upload-id",
  "key": "uploads/1741820000000-ab12cd34-large-video.mp4",
  "fileUrl": "https://..."
}
```

### `POST /api/s3/multipart/presign-part`

Request:

```json
{
  "key": "uploads/1741820000000-ab12cd34-large-video.mp4",
  "uploadId": "example-upload-id",
  "partNumber": 1
}
```

Response:

```json
{
  "success": true,
  "uploadUrl": "https://...",
  "partNumber": 1
}
```

### `POST /api/s3/multipart/complete`

Request:

```json
{
  "key": "uploads/1741820000000-ab12cd34-large-video.mp4",
  "uploadId": "example-upload-id",
  "parts": [
    { "partNumber": 1, "eTag": "\"etag-part-1\"" },
    { "partNumber": 2, "eTag": "\"etag-part-2\"" }
  ]
}
```

### `POST /api/s3/multipart/abort`

Request:

```json
{
  "key": "uploads/1741820000000-ab12cd34-large-video.mp4",
  "uploadId": "example-upload-id"
}
```

## Notes About `fileUrl`

- If your bucket or object is private, the returned `fileUrl` may not open publicly.
- In many apps, the better pattern is to store only the S3 object `key` and generate a signed GET URL later when you need to view or download the file.
- If you want that behavior now, return `fileUrl: null` from the server and persist the `key` in your application instead.

## Testing With a Large MP4

1. Start the server with `yarn dev`.
2. In Postman, call `POST http://localhost:3000/api/s3/presign`.
3. Send JSON like:

```json
{
  "fileName": "large-video.mp4",
  "fileType": "video/mp4"
}
```

4. Copy `uploadUrl` from the response.
5. Create a new Postman request with method `PUT` and paste the `uploadUrl`.
6. Set `Body -> binary` and choose the actual video file.
7. Set `Content-Type` to the same `fileType` used when generating the presigned URL.
8. Send the request and verify the object in S3.

## Browser Example For Large Files

Use `PUT /api/s3/presign` for smaller uploads and switch to multipart for larger files. A common threshold is `100MB`.

```ts
async function uploadLargeFile(file: File): Promise<{ key: string; fileUrl: string }> {
  const chunkSize = 10 * 1024 * 1024;

  const startResponse = await fetch("http://localhost:3000/api/s3/multipart/start", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      fileName: file.name,
      fileType: file.type || "application/octet-stream"
    })
  });

  const startResult = await startResponse.json();

  if (!startResult.success) {
    throw new Error(startResult.error || "Failed to start multipart upload.");
  }

  const partCount = Math.ceil(file.size / chunkSize);

  try {
    const uploadedParts = await Promise.all(
      Array.from({ length: partCount }, async (_, index) => {
        const partNumber = index + 1;
        const chunk = file.slice(index * chunkSize, Math.min(file.size, (index + 1) * chunkSize));

        const presignResponse = await fetch("http://localhost:3000/api/s3/multipart/presign-part", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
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

        return { partNumber, eTag };
      })
    );

    const completeResponse = await fetch("http://localhost:3000/api/s3/multipart/complete", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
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

    return {
      key: completeResult.key,
      fileUrl: completeResult.fileUrl
    };
  } catch (error) {
    await fetch("http://localhost:3000/api/s3/multipart/abort", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        key: startResult.key,
        uploadId: startResult.uploadId
      })
    });

    throw error;
  }
}
```
# multipart-s3-upload-demo
