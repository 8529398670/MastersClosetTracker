// The check-in history: every collection day, and one day's check-ins.

const ClosetHistory = ClosetScreens.add( {
  view: "check-ins",

  init() {
    Dom.get( "history-order" ).addEventListener( "change" , () => this.refresh() );
    Dom.get( "history-download" ).addEventListener( "click" , () => ClosetScreens.download( ClosetScreens.desk.exportHistory() ) );
  },

  open() { this.refresh(); },

  clear() { [ "history-totals" , "history-list" ].forEach( ( id ) => Dom.clear( Dom.get( id ) ) ); },

  refresh() {
    const days = ClosetScreens.desk.days();
    // With those served on paper tickets.
    const served = ( day ) => day.shopped_for + day.manual_shopped_for;
    const sum = ( of ) => days.reduce( ( total , day ) => total + of( day ) , 0 );
    Dom.swap( Dom.get( "history-totals" ),
      ClosetScreens.stat( days.length , ClosetScreens.text( "total_days" ) ),
      ClosetScreens.stat( sum( ( day ) => day.count ) , ClosetScreens.text( "total_check_ins" ) ),
      ClosetScreens.stat( sum( served ) , ClosetScreens.text( "total_served" ) ) );
    const order = Dom.get( "history-order" ).value;
    if ( order === "oldest" ) days.reverse();
    if ( order === "busiest" ) days.sort( ( a , b ) => b.count - a.count );
    if ( order === "served" ) days.sort( ( a , b ) => served( b ) - served( a ) );
    Dom.swap( Dom.get( "history-list" ) , ...( days.length ? days.map( ( day ) => {
      const pills = Dom.el( "span" , { class: "d-flex flex-wrap justify-content-end gap-1" , children: [
        ClosetScreens.pill( ClosetScreens.count( "check_ins" , day.count ) ),
        ClosetScreens.pill( ClosetScreens.text( "served" , { count: served( day ) } ) , "main" ),
        ...( day.manual_shopped_for ? [ ClosetScreens.pill( ClosetScreens.text( "on_paper" , { count: day.manual_shopped_for } ) , "warn" ) ] : [] ),
      ] } );
      return ClosetScreens.pick( day.date , pills , () => ClosetScreens.go( "day" , { day: day.date } ) );
    } ) : [ ClosetScreens.empty( ClosetScreens.text( "no_days" ) ) ] ) );
    const calendar = ClosetScreens.values.ical_url;
    Dom.show( Dom.get( "history-calendar" ) , calendar !== "" );
    Dom.get( "history-calendar" ).href = calendar || "#";
  },
} );

const ClosetDay = ClosetScreens.add( {
  view: "day",
  day: "",
  sort: "time",
  up: true,
  ITEMS: [ "tops" , "bottoms" , "dresses" , "shoes" , "seasonals" , "accessories" , "guests" ],

  init() {
    Dom.get( "day-download" ).addEventListener( "click" , () => ClosetScreens.download( ClosetScreens.desk.exportDay( this.day ) ) );
    Dom.onPress( Dom.get( "day-duplicates" ) , () => this.removeDuplicates() );
    Dom.onSubmit( Dom.get( "day-paper-form" ) , ( event ) => this.savePaper( event ) );
    Dom.all( "[data-day-sort]" ).forEach( ( button ) => button.addEventListener( "click" , () => {
      const sort = button.getAttribute( "data-day-sort" );
      this.up = this.sort === sort ? !this.up : true;
      this.sort = sort;
      this.refresh();
    } ) );
  },

  // Without one: today.
  open( { day } ) {
    this.day = day || ClosetDays.label( ClosetScreens.desk.today() );
    this.shown = null;
    this.refresh();
  },

  clear() {
    this.day = "";
    this.shown = null;
    [ "day-pills" , "day-rows" , "day-title" ].forEach( ( id ) => Dom.clear( Dom.get( id ) ) );
  },

  editing() {
    return this.shown !== null && Dom.get( "day-paper" ).value !== String( this.shown );
  },

  // A family's second check-in of the day, and any after it.
  extra( visits ) {
    const seen = new Set();
    return visits.filter( ( visit ) => seen.has( visit.uuid ) || !seen.add( visit.uuid ) );
  },

  refresh() {
    const { check_ins: visits , manual } = ClosetScreens.desk.day( this.day );
    const { admin } = ClosetScreens;
    Dom.text( Dom.get( "day-title" ) , this.day );
    // Not while someone is typing another number.
    if ( !this.editing() ) Dom.get( "day-paper" ).value = this.shown = manual.shopped_for;
    const extra = new Set( this.extra( visits ).map( ( visit ) => visit.ULID ) );
    const served = visits.reduce( ( sum , visit ) => sum + visit.shopping.shopping_for , 0 );
    const firsts = visits.filter( ( visit ) => visit.first_visit ).length;
    Dom.swap( Dom.get( "day-pills" ),
      ClosetScreens.pill( ClosetScreens.count( "check_ins" , visits.length ) ),
      ClosetScreens.pill( ClosetScreens.text( "people_served" , { count: served + manual.shopped_for } ) , "main" ),
      manual.shopped_for > 0 && ClosetScreens.pill( ClosetScreens.text( "here_and_paper" , { here: served , paper: manual.shopped_for } ) , "warn" ),
      firsts > 0 && ClosetScreens.pill( ClosetScreens.count( "new_families" , firsts ) , "good" ),
      extra.size > 0 && ClosetScreens.pill( ClosetScreens.count( "extra" , extra.size ) , "bad" ) );
    Dom.show( Dom.get( "day-duplicates" ) , admin && extra.size > 0 );
    Dom.show( Dom.get( "day-empty" ) , !visits.length );
    Dom.show( Dom.get( "day-table" ) , visits.length > 0 );
    Dom.all( "[data-day-sort]" ).forEach( ( button ) => {
      const on = button.getAttribute( "data-day-sort" ) === this.sort;
      if ( on ) button.closest( "th" ).setAttribute( "aria-sort" , this.up ? "ascending" : "descending" );
      else button.closest( "th" ).removeAttribute( "aria-sort" );
    } );
    const by = {
      name: ( a , b ) => a.name.localeCompare( b.name ),
      time: ( a , b ) => ClosetText.order( a.time , b.time ),
      people: ( a , b ) => a.shopping.shopping_for - b.shopping.shopping_for,
    }[ this.sort ];
    const rows = visits.slice().sort( ( a , b ) => by( a , b ) * ( this.up ? 1 : -1 ) );
    Dom.swap( Dom.get( "day-rows" ) , ...rows.map( ( visit ) => this.row( visit , extra.has( visit.ULID ) , admin ) ) );
  },

  row( visit , extra , admin ) {
    const cell = ( key , content , number ) => Dom.el( "td" , { class: number ? "text-sm-end" : "" , attrs: { "data-label": ClosetScreens.text( key ) } , ...( content instanceof Node ? { children: [ content ] } : { text: content } ) } );
    const name = Dom.el( "span" , { children: [ Dom.el( "span" , { text: visit.name } ) ] } );
    if ( visit.number ) name.append( " " , Dom.el( "span" , { class: "small text-body-secondary" , text: ClosetScreens.text( "visit_number" , { number: visit.number } ) , attrs: { title: ClosetScreens.text( "visit_number_hint" ) } } ) );
    if ( visit.first_visit ) name.append( " " , Dom.badge( ClosetScreens.text( "new" ) , "success" ) );
    if ( extra ) name.append( " " , Dom.badge( ClosetScreens.text( "badge_double" ) , "danger" ) );
    const cells = [
      cell( "name" , name ) , cell( "time" , visit.time.slice( 0 , 5 ) ) , cell( "kind" , visit.type ) , cell( "for" , visit.shopping.shopping_for , true ),
      ...this.ITEMS.map( ( item ) => cell( "item_" + item , visit.shopping[ item ] , true ) ),
    ];
    const actions = [];
    if ( ClosetPrinter.can( visit.ULID ) ) actions.push( ClosetScreens.button( "" , () => ClosetPrinter.visit( visit.ULID ) , { icon: "bi-printer" , label: ClosetScreens.text( "print_visit" , { name: visit.name } ) , class: "btn-sm" , write: true } ) );
    if ( admin ) actions.push( ClosetScreens.button( "" , () => this.remove( [ visit ] , "undo_visit" ) , { tone: "outline-danger" , icon: "bi-trash" , label: ClosetScreens.text( "delete_visit" , { name: visit.name } ) , class: "btn-sm" } ) );
    cells.push( Dom.el( "td" , { children: actions.length ? [ Dom.el( "div" , { class: "row-actions" , children: actions } ) ] : [] } ) );
    return Dom.el( "tr" , { class: extra ? "closet-row-extra" : visit.first_visit ? "closet-row-first" : "" , children: cells } );
  },

  async remove( visits , label ) {
    const { desk } = ClosetScreens;
    const records = new Map();
    await ClosetScreens.save( label,
      async () => { for ( const { ULID: id } of visits ) records.set( id , await desk.removeVisit( id ) ); },
      async () => { for ( const [ id , record ] of records ) await desk.putBackVisit( id , record ); } );
  },

  async removeDuplicates() {
    const extra = this.extra( ClosetScreens.desk.day( this.day ).check_ins );
    if ( !extra.length || !await Dom.confirm( ClosetScreens.count( "extra_confirm" , extra.length ) ) ) return;
    await this.remove( extra , "undo_visits" );
  },

  async savePaper( event ) {
    event.preventDefault();
    const { desk } = ClosetScreens;
    const { day } = this;
    const before = desk.manual( day ).shopped_for;
    const count = Math.max( Math.trunc( Number( Dom.get( "day-paper" ).value ) ) || 0 , 0 );
    const set = async ( number ) => {
      // So that the box takes the saved number.
      this.shown = null;
      await desk.setTally( day , { shopped_for: number } );
      if ( ClosetScreens.desk === desk && this.day === day ) this.refresh();
    };
    if ( count === before ) {
      this.shown = null;
      this.refresh();
      return;
    }
    if ( await ClosetScreens.save( "undo_paper" , () => set( count ) , () => set( before ) ) ) Undo.saved( Dom.get( "day-paper-form" ) );
  },
} );
