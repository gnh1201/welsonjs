# Catswords.Phantomizer

**Catswords.Phantomizer** is an HTTP-based dynamic-link library (DLL) loader designed for .NET applications.
It allows your application to fetch and load assemblies directly from your CDN (Azure Blob, S3, Cloudflare R2, etc.) at runtime, with optional GZip compression support.

![Catswords.Phantomizer Structure Overview](https://catswords.blob.core.windows.net/welsonjs/images/phantomizer_cover.png)

---

## 🚀 Features

* Load managed (`*.dll`) and native (`*.dll`) assemblies over **HTTPS only**
* Optional `.dll.gz` decompression for faster network delivery
* CDN-friendly URL structure
* Easy bootstrap through a small embedded loader
* Loader is implemented using **pure .NET BCL only** without external dependencies (.NET Fx/Core fully supported)
* Built-in **code-signing verification** support to ensure assemblies are trusted and tamper-free
* An efficient integrity verification process based on an integrity manifest (NFT-grade immutability)

---

## 📦 How to Use

### 1. Embed Phantomizer into your project

You can include **Catswords.Phantomizer** in your project using one of the following methods:

| Method | Description | When to Use | Setup Steps |
|-------|-------------|--------------|-------------|
| **Resources.resx Embedded File** | Stores `Catswords.Phantomizer.dll.gz` inside `Resources.resx` and loads it at runtime. | Recommended when you want the loader fully self-contained inside your executable. | Add file to `Resources.resx` → Access via `Properties.Resources.Phantomizer`. |
| **Embedded Resource** | Embeds `Catswords.Phantomizer.dll.gz` directly into the assembly manifest (outside of `resx`). | Useful when you prefer not to maintain `.resx` files but still want Phantomizer embedded. | Add file to project → Set *Build Action* = `Embedded Resource` → Load via `GetManifestResourceStream()`. |
| **Normal Assembly Reference (no embedding)** | References `Catswords.Phantomizer.dll` normally through project references. | Use this when you distribute Phantomizer as a standalone DLL instead of embedding it. | Add Phantomizer DLL to your project references → `using Catswords.Phantomizer;`. |

---

### 2. Initialize Phantomizer at application startup

Place the following code inside your `Main` method, static constructor, or any early entry point:

```csharp
static Program() {
    InitializeAssemblyLoader();
}

private static void InitializeAssemblyLoader()
{
    /*
    // Example for Embedded Resource:
    var asm = Assembly.GetExecutingAssembly();
    using (var stream = asm.GetManifestResourceStream(typeof(Program).Namespace + ".Resources.Catswords.Phantomizer.dll.gz"))
    {
        // decompress and load...
    }
    */

    byte[] gzBytes = Properties.Resources.Phantomizer;

    byte[] dllBytes;
    using (var input = new MemoryStream(gzBytes))
    using (var gz = new GZipStream(input, CompressionMode.Decompress))
    using (var output = new MemoryStream())
    {
        gz.CopyTo(output);
        dllBytes = output.ToArray();
    }

    Assembly phantomAsm = Assembly.Load(dllBytes);
    Type loaderType = phantomAsm.GetType("Catswords.Phantomizer.AssemblyLoader", true);

    loaderType.GetProperty("BaseUrl")?.SetValue(null, GetAppConfig("AssemblyBaseUrl"));  // Set the CDN base URL
    //loaderType.GetProperty("IntegrityUrl")?.SetValue(null, GetAppConfig("IntegrityUrl"));  // (Optional) Set the integrity URL
    loaderType.GetProperty("LoaderNamespace")?.SetValue(null, typeof(Program).Namespace);
    loaderType.GetProperty("AppName")?.SetValue(null, "WelsonJS");                       // Application name
    //loaderType.GetMethod("AddAllowedUriScheme")?.Invoke(null, new object[] { Uri.UriSchemeHttp }); // (Optional) Allow insecure HTTP (not recommended)
    loaderType.GetMethod("Register")?.Invoke(null, null);

    var loadNativeModulesMethod = loaderType.GetMethod(
        "LoadNativeModules",
        BindingFlags.Public | BindingFlags.Static,
        binder: null,
        types: new[] { typeof(string), typeof(Version), typeof(string[]) },
        modifiers: null
    );

    if (loadNativeModulesMethod == null)
        throw new InvalidOperationException("LoadNativeModules(string, Version, string[]) method not found.");

    loadNativeModulesMethod.Invoke(null, new object[]
    {
        "ChakraCore",
        new Version(1, 13, 0, 0),
        new[] { "ChakraCore.dll" }
    });
}
```

If embedding is not required, you can reference Phantomizer directly:

```csharp
using Catswords.Phantomizer;

static void Main(string[] args)
{
    AssemblyLoader.BaseUrl = GetAppConfig("AssemblyBaseUrl");   // Configure CDN base URL
    //AssemblyLoader.IntegrityUrl = GetAppConfig("AssemblyIntegrityUrl");  // (Optional) Set the integrity URL
    AssemblyLoader.LoaderNamespace = typeof(Program).Namespace;
    AssemblyLoader.AppName = "WelsonJS";
    //AssemblyLoader.AddAllowedUriScheme(Uri.UriSchemeHttp); // (Optional) Allow insecure HTTP (not recommended)
    AssemblyLoader.Register();

    AssemblyLoader.LoadNativeModules(
        "ChakraCore",
        new Version(1, 13, 0, 0),
        new[] { "ChakraCore.dll" }
    );
}
```

---

### 3. Upload your DLL files to a CDN

Upload your managed and native assemblies to your CDN following the URL pattern below.

#### 📁 URL Rules

| Type               | Example URL                                                                         | Description                     |
| ------------------ | ----------------------------------------------------------------------------------- | ------------------------------- |
| Managed DLL        | `https://example.cdn.tld/packages/managed/MyManagedLib/1.0.0.0/MyManagedLib.dll`    | Normal .NET assembly            |
| Managed DLL (GZip) | `https://example.cdn.tld/packages/managed/MyManagedLib/1.0.0.0/MyManagedLib.dll.gz` | GZip-compressed .NET assembly   |
| Native DLL         | `https://example.cdn.tld/packages/native/MyNativeLib/1.0.0.0/MyNativeLib.dll`       | Native assembly                 |
| Native DLL (GZip)  | `https://example.cdn.tld/packages/native/MyNativeLib/1.0.0.0/MyNativeLib.dll.gz`    | GZip-compressed native assembly |

#### 🧬 Native releases per architecture, with a hash list

`LoadNativeModules(string ownerAssemblyName, string release, IList<string> fileNames)` loads the native modules of a release for the architecture of the current process (`x86`, `x64` or `arm64`). Each architecture is a folder `<release>-<arch>`, named like the other native builds in the storage, with its own hash list:

| File | Example URL |
| --- | --- |
| Hash list | `https://example.cdn.tld/packages/native/MyNativeLib/1.0.0-x64/SHA256SUMS.txt` |
| Native DLL | `https://example.cdn.tld/packages/native/MyNativeLib/1.0.0-x64/MyNativeLib.dll` (and `.dll.gz`) |

`SHA256SUMS.txt` has one `<sha256>  <file>` line per file, as `sha256sum` writes it. A module is loaded only when it is listed, its SHA-256 matches the list (a cached copy that does not match is downloaded again) and it has a valid Authenticode signature. Releases published before this layout (`<release>/<arch>/<file>` with one `SHA256SUMS.txt` of `<arch>/<file>` lines) stay in the storage for the launchers that ask for them. For these modules the hash list takes the place of the Integrity URL. They are cached in `%APPDATA%\<AppName>\assembly\<Name>\<release>\<arch>\`.

```csharp
AssemblyLoader.LoadNativeModules("ChakraCore", "1.13.0.97e68c9.1", new[] { "ChakraCore.dll" });
```

---

### 4. 🎉 Start loading assemblies over HTTP

Once Phantomizer is initialized, your application will automatically fetch missing assemblies from your CDN.

---

## 🛡 Integrity Manifest (Integrity URL)

Phantomizer can verify assemblies before loading them by downloading an integrity manifest (XML).

You can host this integrity file anywhere — **preferably separate from your main CDN**, to prevent tampering and ensure independent verification of assembly integrity.

### 🔒 Why separate Integrity URL and main CDN?

Separating them prevents a compromised CDN bucket from serving malicious DLLs **and falsifying the integrity file**. Phantomizer can **trust the integrity manifest**, even if the main CDN is partially compromised.

### ✔ Recommended: Filebase (IPFS-pinning, NFT-grade immutability)

Filebase provides **immutable IPFS-based storage**, which is widely used in blockchain ecosystems — including **NFT metadata storage** — due to its strong guarantees of *content-addressing* and *tamper resistance*.
Once uploaded and pinned, the file cannot be silently modified without changing its IPFS hash (CID), making it ideal for hosting integrity manifests.

👉 **Recommended signup (with pinning support):** [Filebase](https://console.filebase.com/signup?ref=d44f5cc9cff7)

### ✔ Integrity Manifest Example (from `integrity.xml`)

```xml
<AssemblyIntegrity schemaVersion="1" generatedAt="2025-12-10T00:00:00Z">
  <Hashes>
    <Hash
      value="5e274b47fc60c74159b4d1e21e70c0edf8e0936bdabc46b632525d09ca2fbae8"
      algorithm="SHA256"
      assemblyName="ChakraCore"
      assemblyType="native"
      version="1.13.0.0"
      platform="x86"
      compression="none"
      fileName="ChakraCore.dll" />

    <!-- ... more entries ... -->
  </Hashes>
</AssemblyIntegrity>
```

If the manifest cannot be downloaded from the Integrity URL, Phantomizer loads `integrity.config.xml` from the application folder (`AppDomain.CurrentDomain.BaseDirectory`) instead. When neither can be loaded, the error carries both failures.

---

### 🔄 curl.exe Fallback on Legacy Windows

An example error when TLS connection fails:

```
The request was aborted: Could not create SSL/TLS secure channel.
```

If TLS connectivity issues occur on older versions of Windows (earlier than Windows 10), it is possible to fall back to using `curl.exe`. In this case, the `curl.exe` binary must pass an integrity check.

```csharp
// curl.exe integrity hash can be added here if needed
// e.g., 23b24c6a2dc39dbfd83522968d99096fc6076130a6de7a489bc0380cce89143d (curl-8.17.0-win-x86-full.2025-11-09, Muldersoft)
loaderType.GetMethod("AddIntegrityHash")?.Invoke(null, new object[] { GetAppConfig("IntegrityHashCurl") });

/*
// if use non-reflective call
// curl.exe integrity hash can be added here if needed
// e.g., 23b24c6a2dc39dbfd83522968d99096fc6076130a6de7a489bc0380cce89143d (curl-8.17.0-win-x86-full.2025-11-09, Muldersoft)
AssemblyLoader.AddIntegrityHash(GetAppConfig("IntegrityHashCurl"));
*/
```

---

## 📥 Download the pre-compiled file

* [Download Catswords.Phantomizer.dll.gz (catswords.blob.core.windows.net)](https://catswords.blob.core.windows.net/welsonjs/packages/managed/Catswords.Phantomizer/1.0.0.2/Catswords.Phantomizer.dll.gz)

---

## Report abuse
* [GitHub Security Advisories (gnh1201/welsonjs)](https://github.com/gnh1201/welsonjs/security)
* [abuse@catswords.re.kr](mailto:abuse@catswords.re.kr)

## Join the community
I am always open. Collaboration, opportunities, and community activities are all welcome.

* ActivityPub [@catswords_oss@catswords.social](https://catswords.social/@catswords_oss)
* XMPP [catswords@conference.omemo.id](xmpp:catswords@conference.omemo.id?join)
* [Join Catswords OSS on Microsoft Teams (teams.live.com)](https://teams.live.com/l/community/FEACHncAhq8ldnojAI)
* [Join Catswords OSS #welsonjs on Discord (discord.gg)](https://discord.gg/XKG5CjtXEj)
