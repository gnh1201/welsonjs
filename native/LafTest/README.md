# LafTest

Small C++/WinRT command-line probe for the Language Model LAF flow and direct model access.

## Build

Open LafTest.sln in Visual Studio 2022 or newer and build ARM64 or x64. NuGet restore uses Windows App SDK 1.8.6 and the C++/WinRT package. Launch the program from a process with the package identity Microsoft approved for the LAF request; an arbitrary unpackaged process may not receive the expected result.

## Run

    .\native\LafTest\out\ARM64\Release\LafTest.exe --token <LAF-token>
    .\native\LafTest\out\ARM64\Release\LafTest.exe --no-token

--token calls TryUnlockFeature with the approved feature ID and attestation. Available means the token path was accepted. AvailableWithoutToken means access was granted without token validation, so it does **not** prove that the supplied token is valid. --no-token skips the LAF call and goes straight to the model API.

Both successful LAF access and the direct path continue to GetReadyState, model creation, and one short inference when the model is already ready. The program never calls EnsureReadyAsync; a model that is not ready is reported without starting a download.

## Token handling and exit codes

The token is not printed or written to disk. The argument buffer is cleared after it is copied, but the original process command line can still be visible to process-inspection tools, and the command may remain in shell history. Use this CLI mode only in a suitable test environment; avoid putting a production token in a script or repository.

Exit codes: 0 inference succeeded; 2 LAF access was denied or unknown; 3 model is not ready; 10 WinRT failure; 11 other native exception; 64 invalid arguments.

The package identity and signing requirements are external to this probe. It does not install a package, alter security policy, or create signing certificates.
