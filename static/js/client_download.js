// The print helper's card on Account. It shows a one-line command for one
// kind of computer, which fetches the helper (cmd/client) in a terminal, so no
// browser's download checks are in the way, checks that it is the build the
// closet lists, by its sha512, and installs it. Nothing in the
// command is secret: the helper only prints for this closet's own pages.
const ClientDownload = {
  // The closet's names for each build.
  SYSTEMS: [ "windows" , "macos-arm64" , "macos-intel" , "linux" ],

  // The sha512 of each build, by system, once the closet has said.
  files: null,

  init( me ) {
    const panel = Dom.get( "client-panel" );
    if ( !me.closet_enabled || me.viewing ) return;
    Dom.show( panel , true );
    const select = Dom.get( "client-os" );
    select.replaceChildren( ...this.SYSTEMS.map( ( each ) => Dom.el( "option" , { text: I18n.get( "account.client_system_" + each.replace( "-" , "_" ) ) , attrs: { value: each } } ) ) );
    select.value = this.detect();
    this.load();
    PrintHelper.init();
    if ( this.bound ) return;
    this.bound = true;
    select.addEventListener( "change" , () => ( this.files ? this.show() : this.load() ) );
    Dom.onPress( Dom.get( "client-copy" ) , async () => {
      await Dom.copy( Dom.get( "client-command" ) );
      PrintHelper.expect();
    } );
  },

  async load() {
    let problem = "";
    this.show( problem );
    try {
      this.files = ( await Api.clientVersion() ).files;
    } catch ( error ) {
      problem = error.message;
    }
    this.show( problem );
  },

  // The command for the chosen system. There is none without its hash: then
  // problem, or that the closet has no such program, stands in its place.
  show( problem ) {
    const system = Dom.get( "client-os" ).value;
    const hash = this.files && this.files[ system ];
    Dom.get( "client-copy" ).disabled = !hash;
    const windows = system === "windows";
    Dom.text( Dom.get( "client-run" ) , I18n.get( windows ? "account.client_run_windows" : "account.client_run_unix" ) );
    const command = hash ? this.command( system , hash , window.location.origin , I18n.get( "account.client_mismatch" ) ) : "";
    Dom.text( Dom.get( "client-command" ) , command || problem || ( this.files ? I18n.get( "errors.client_missing" ) : "" ) );
  },

  // PowerShell on Windows, which every Windows has with curl.exe; the shell of
  // Terminal on a Mac or Linux. Each fetches the helper into the temporary
  // folder, checks its sha512, installs it from there for this closet, and
  // removes that copy. One with another hash is never run: mismatch is said
  // instead.
  // Out-Host: PowerShell waits for a program without a window, and shows what
  // it says, only when that is passed on.
  command( system , hash , closet , mismatch ) {
    const url = closet + "/api/client/binary?os=" + system;
    if ( system === "windows" ) {
      return "$f=\"$env:TEMP\\closet.exe\"; curl.exe -fLo $f \"" + url + "\"; if ($?) { if ((Get-FileHash -LiteralPath $f -Algorithm SHA512).Hash -eq '" + hash + "') { & $f install '" + closet + "' | Out-Host } else { Write-Host '" + mismatch.replace( /['\u2018\u2019]/g , "$&$&" ) + "' } }; Remove-Item $f -ErrorAction Ignore";
    }
    // A Mac has shasum, and Linux sha512sum. mktemp: a name nobody else on the
    // computer could have taken, or change after the check.
    const sum = system === "linux" ? "sha512sum" : "shasum -a 512";
    return "f=\"$(mktemp)\" && curl -fLo \"$f\" \"" + url + "\" && if " + sum + " < \"$f\" | grep -q '^" + hash + " '; then chmod +x \"$f\" && \"$f\" install '" + closet + "'; else echo '" + mismatch.replace( /'/g , "'\\''" ) + "'; fi; rm -f \"$f\"";
  },

  // Windows, a Mac (Apple silicon: browsers do not tell the two kinds apart,
  // and Intel Macs are no longer made), or Linux.
  detect() {
    const said = ( ( navigator.userAgentData && navigator.userAgentData.platform ) || navigator.platform || navigator.userAgent || "" ).toLowerCase();
    if ( said.includes( "win" ) ) return "windows";
    if ( said.includes( "mac" ) ) return "macos-arm64";
    if ( said.includes( "linux" ) || said.includes( "x11" ) ) return "linux";
    return "windows";
  },
};
