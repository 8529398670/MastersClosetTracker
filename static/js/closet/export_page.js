// Everything that can be taken out of the closet as a file: the spreadsheets,
// and for admins the full closet copy, which import_page.js brings back.
const ClosetExportPage = ClosetScreens.add( {
  view: "export",

  init() {
    const { download } = ClosetScreens;
    Dom.onPress( Dom.get( "export-families" ) , () => download( ClosetScreens.desk.exportFamilies() ) );
    Dom.onPress( Dom.get( "export-check-ins" ) , () => download( ClosetScreens.desk.exportHistory() ) );
    Dom.onPress( Dom.get( "export-barcodes" ) , () => download( ClosetScreens.desk.exportBarcodes() ) );
    Dom.onPress( Dom.get( "export-copy" ) , () => this.copy() );
    Dom.onPress( Dom.get( "export-sheet" ) , () => this.sendSheet() );
  },

  open() { this.refresh(); },
  clear() {},

  refresh() {
    Dom.show( Dom.get( "export-copy-card" ) , ClosetScreens.admin );
    const calendar = ClosetScreens.values.ical_url;
    Dom.show( Dom.get( "export-calendar-card" ) , calendar !== "" );
    Dom.get( "export-calendar" ).href = calendar || "#";
    this.paintSheet();
  },

  // How the last sending to the Google Sheet went, on this laptop.
  paintSheet() {
    const { desk } = ClosetScreens , sent = desk.sheetSent;
    Dom.show( Dom.get( "export-sheet-card" ) , desk.googleSheet !== null );
    const state = !sent ? ClosetScreens.text( "export_sheet_waiting" )
      : sent.error ? ClosetScreens.text( "export_sheet_failed" , { reason: Dom.worded( sent.error ) } )
      : ClosetScreens.text( "export_sheet_sent" , { when: Dom.ago( new Date( sent.at ) ) } );
    Dom.text( Dom.get( "export-sheet-state" ) , state );
  },

  async sendSheet() {
    try {
      const count = await ClosetScreens.desk.sendDays();
      Dom.toast( count ? ClosetScreens.count( "export_sheet_done" , count ) : ClosetScreens.text( "export_sheet_none" ) , "ok" );
    } catch ( error ) {
      App.showError( Dom.worded( error ) );
    }
    this.paintSheet();
  },

  async copy() {
    try {
      const { name , bytes , counts , broken } = await ClosetScreens.desk.exportCopy();
      ClosetScreens.download( { name: name , bytes: bytes , type: "application/json" } );
      if ( broken ) App.showError( ClosetScreens.text( "copy_broken" , { count: broken } ) );
      else Dom.toast( ClosetScreens.text( "copy_made" , { families: counts.clients , visits: counts.visits } ) , "ok" );
    } catch ( error ) {
      App.showError( Dom.worded( error ) );
    }
  },
} );
