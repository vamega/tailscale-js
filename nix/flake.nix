{
  description = "Pinned libtailscale and local tailnet fixture for binding development";

  inputs = {
    nixpkgs.url = "github:NixOS/nixpkgs/nixpkgs-unstable";
    runtimes.follows = "nixpkgs";
    libtailscale = {
      url = "github:vamega/libtailscale/Tailscale";
      flake = false;
    };
    upstreamSource = {
      url = "github:tailscale/libtailscale";
      flake = false;
    };
  };

  outputs = { nixpkgs, runtimes, libtailscale, upstreamSource, ... }:
    let
      forSystems = nixpkgs.lib.genAttrs [ "x86_64-linux" "aarch64-linux" ];
      packages = forSystems (system:
        let
          pkgs = nixpkgs.legacyPackages.${system};
          buildLibrary = source: pkgs.buildGo127Module {
            pname = "libtailscale";
            version = "unstable-${source.shortRev}";
            src = source;
            vendorHash = "sha256-owMMZtsg3kYrOJtpHeWWau3fx3u2+WeZ6CLz1+hQHik=";
            env.CGO_ENABLED = "1";
            buildPhase = ''
              runHook preBuild
              go build -trimpath -buildmode=c-shared -o libtailscale.so .
              runHook postBuild
            '';
            checkPhase = ''
              runHook preCheck
              go test -timeout=5m .
              runHook postCheck
            '';
            installPhase = ''
              runHook preInstall
              install -Dm755 libtailscale.so "$out/lib/libtailscale.so"
              install -Dm644 tailscale.h "$out/include/tailscale.h"
              runHook postInstall
            '';
          };
          native = buildLibrary libtailscale;
          upstream = buildLibrary upstreamSource;
        in {
          inherit upstream;
          default = native;
          tstestcontrol = native.overrideAttrs (_: {
            pname = "tstestcontrol";
            goModules = native.goModules;
            buildPhase = ''
              runHook preBuild
              go test -trimpath -c -o tstestcontrol-bin ${./control_test.go}
              runHook postBuild
            '';
            doCheck = false;
            installPhase = ''
              install -Dm755 tstestcontrol-bin "$out/bin/tstestcontrol"
            '';
          });
        });
    in {
      inherit packages;
      devShells = forSystems (system:
        let
          pkgs = nixpkgs.legacyPackages.${system};
          runtimePkgs = runtimes.legacyPackages.${system};
          native = packages.${system}.default;
          shellFor = node: pkgs.mkShell {
            packages = [ node runtimePkgs.bun pkgs.go_1_27 packages.${system}.tstestcontrol ];
            LIBTAILSCALE_PATH = "${native}/lib/libtailscale.so";
            LIBTAILSCALE_LICENSE = "${libtailscale}/LICENSE";
            LIBTAILSCALE_INCLUDE_DIR = "${native}/include";
            NODE_INCLUDE_DIR = "${node}/include/node";
            # Koffi, a test-only Hegel dependency, loads its published C++ addon
            # using the host runtime's dynamic library search path.
            LD_LIBRARY_PATH = pkgs.lib.makeLibraryPath [ pkgs.stdenv.cc.cc.lib ];
          };
        in rec {
          node22 = shellFor runtimePkgs.nodejs_22;
          node24 = shellFor runtimePkgs.nodejs_24;
          node26 = shellFor runtimePkgs.nodejs_26;
          default = node26;
        });
    };
}
