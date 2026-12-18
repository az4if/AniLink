# Image Host

A lightweight static no image host powered by **Cloudflare Workers**.

## Project Structure

```text
no-image/
├── images/
│   └── NO_IMAGE_1080p.webp
├── _headers
├── wrangler.jsonc
└── README.md
```

## Deployment to Cloudflare

### Method 1: Drag & Drop (Cloudflare Dashboard)

You can deploy your image host directly through the Cloudflare dashboard without installing Node.js or using the terminal.

1. Open the [Cloudflare Dashboard](https://dash.cloudflare.com/).
2. Navigate to **Workers & Pages**.
3. Click **Create**.
4. Select **Create Worker**.
5. Give your Worker a name (e.g. `no-image`).
6. Click **Deploy**.
7. Once deployed, open your newly created Worker.
8. Navigate to **Settings → Assets** (or the Static Assets section, depending on the dashboard interface).
9. Configure your static assets directory and upload your project files if the dashboard offers that option.

**Note:** Cloudflare's standard Worker Quick Edit or script upload is not the same as static asset deployment. If the dashboard does not offer directory upload, use Method 2 below.

### Method 2: Drag & Drop using Cloudflare Pages

If you want a completely browser-based drag-and-drop deployment:

1. Open [Cloudflare Dashboard](https://dash.cloudflare.com/).
2. Navigate to **Workers & Pages**.
3. Click **Create application**.
4. Select **Pages**.
5. Choose **Upload assets** / **Direct Upload**.
6. Enter a project name (e.g. `no-image`).
7. Drag and drop your project folder containing the `images` directory and `_headers` file.
8. Click **Deploy site**.

Your image will be available at:

```text
https://no-image.pages.dev/images/NO_IMAGE_1080p.webp
```

### Method 3: Wrangler CLI

#### Requirements

- A Cloudflare account
- Node.js and npm

Install Wrangler:

```bash
npm install -D wrangler
```

Login:

```bash
npx wrangler login
```

Deploy:

```bash
npx wrangler deploy
```

## Accessing Images

For Cloudflare Workers:

```text
https://no-image.YOUR-SUBDOMAIN.workers.dev/images/NO_IMAGE_1080p.webp
```

For Cloudflare Pages:

```text
https://no-image.pages.dev/images/NO_IMAGE_1080p.webp
```

## Adding More Images

Place additional images inside the `images/` directory:

```text
images/
├── NO_IMAGE_1080p.webp
├── placeholder.webp
├── banner.webp
└── thumbnail.webp
```

Redeploy your project to publish new images.

`index.html` is a gallery of every image (extension badge, Copy URL and Download buttons). A static host can't list a folder, so after adding a file also add one line for it to the `IMAGES` list near the bottom of `index.html`.

## Cache Configuration

Create a `_headers` file:

```text
/images/*
  Cache-Control: public, max-age=31536000, immutable
```

This enables long-term browser caching.

**Tip:** Use a new filename whenever you update an image to avoid outdated cached versions.

## Local Development

```bash
npx wrangler dev
```

## Features

- Free image hosting
- HTTPS-enabled public URLs
- Global Cloudflare CDN
- WebP image support
- Long-term caching
- No database required
- No backend server required
- Easy drag-and-drop deployment through Cloudflare Pages

---

**Powered by Cloudflare.**