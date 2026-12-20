// Every barcode of every family, and those more than one family has.
const ClosetBarcodes = ClosetScreens.add( {
  view: "barcodes",

  init() {
    Dom.get( "barcodes-search" ).addEventListener( "input" , () => this.refresh() );
    [ "barcodes-order" , "barcodes-shared" ].forEach( ( id ) => Dom.get( id ).addEventListener( "change" , () => this.refresh() ) );
    Dom.get( "barcodes-download" ).addEventListener( "click" , () => ClosetScreens.download( ClosetScreens.desk.exportBarcodes() ) );
  },

  open() { this.refresh(); },

  clear() {
    Dom.get( "barcodes-search" ).value = "";
    [ "barcodes-totals" , "barcodes-list" ].forEach( ( id ) => Dom.clear( Dom.get( id ) ) );
  },

  refresh() {
    const all = ClosetScreens.desk.barcodes();
    const shared = new Set( all.filter( ( row ) => row.owners > 1 ).map( ( row ) => row.barcode ) ).size;
    Dom.swap( Dom.get( "barcodes-totals" ),
      ClosetScreens.stat( all.length , ClosetScreens.text( "total_barcodes" ) ),
      ClosetScreens.stat( new Set( all.map( ( row ) => row.client_id ) ).size , ClosetScreens.text( "total_families" ) ),
      ClosetScreens.stat( shared , ClosetScreens.text( "total_shared" ) , shared ? "warn" : "" ) );
    const only = Dom.get( "barcodes-shared" ).checked;
    const typed = ClosetText.fold( ClosetScreens.desk.barcodeIn( Dom.get( "barcodes-search" ).value ) );
    const rows = all.filter( ( row ) => ( !only || row.owners > 1 ) && ( !typed || ClosetText.fold( row.barcode ).includes( typed ) || ClosetText.fold( row.name ).includes( typed ) ) );
    const barcode = ( a , b ) => a.barcode.localeCompare( b.barcode ) , name = ( a , b ) => a.name.localeCompare( b.name );
    const order = Dom.get( "barcodes-order" ).value;
    // They come newest first, those without a date last.
    if ( order === "oldest" ) rows.sort( ( a , b ) => ( Date.parse( a.assigned_at ) || Infinity ) - ( Date.parse( b.assigned_at ) || Infinity ) || barcode( a , b ) );
    if ( order === "barcode" ) rows.sort( ( a , b ) => barcode( a , b ) || name( a , b ) );
    if ( order === "name" ) rows.sort( ( a , b ) => name( a , b ) || barcode( a , b ) );
    // The families of one barcode together, to compare.
    if ( only ) rows.sort( barcode );
    Dom.swap( Dom.get( "barcodes-list" ) , ...( rows.length ? rows.map( ( row ) => this.row( row ) ) : [ ClosetScreens.empty( ClosetScreens.text( all.length ? "barcodes_no_match" : "barcodes_none" ) ) ] ) );
  },

  row( { barcode , name , client_id , assigned_at , estimated , owners } ) {
    const date = assigned_at ? new Date( assigned_at ).toLocaleDateString( undefined , { year: "numeric" , month: "short" , day: "numeric" , timeZone: ClosetScreens.desk.index.zone } ) : "";
    return Dom.el( "div" , { class: "list-group-item closet-pick" + ( owners > 1 ? " closet-shared" : "" ) , children: [
      Dom.el( "div" , { class: "closet-family" , children: [
        Dom.el( "div" , { class: "closet-code" , text: barcode } ),
        Dom.el( "div" , { class: "text-break" , text: name } ),
      ] } ),
      Dom.el( "div" , { class: "d-flex flex-wrap align-items-center gap-2" , children: [
        ...( owners > 1 ? [ ClosetScreens.pill( ClosetScreens.text( "shared_by" , { count: owners } ) , "warn" ) ] : [] ),
        Dom.el( "span" , { class: "small" + ( estimated ? " text-body-secondary fst-italic" : "" ) , text: date ? ( estimated ? "~" : "" ) + date : ClosetScreens.text( "date_unknown" ) } ),
        ClosetScreens.button( ClosetScreens.text( "edit" ) , () => ClosetScreens.go( "clients" , { family: client_id } ) , { class: "btn-sm" , label: ClosetScreens.text( "edit_named" , { name: name } ) } ),
      ] } ),
    ] } );
  },
} );
