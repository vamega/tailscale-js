{ source, revision }:
let
  project = builtins.getFlake ("path:" + toString ./.);
in
project.packages.${builtins.currentSystem}.upstream.overrideAttrs {
  src = builtins.path { path = /. + source; name = "libtailscale-source"; };
  version = "unstable-" + builtins.substring 0 7 revision;
  vendorHash = null;
}
