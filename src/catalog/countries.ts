/**
 * The 10 countries the agent covers, with every state / province / region and the cities in each.
 * A city line is  "Name | alias1, alias2 | region | flags"
 *   region  = cities of the same region count as "nearby" (Noida is nearby Delhi)
 *   flags   = m  minor city: used for matching only          q  qualified-only: the bare name is shared with another place
 *                           (Portland OR / Portland ME), so only the aliases ("Portland OR") match
 * The state of a job comes from a state name or code in its location ("Austin, TX"), else from its city.
 */
export interface StateDef { slug: string; name: string; aliases: string[]; codes: string[] }
export interface CityDef { name: string; aliases: string[]; region: string; minor: boolean; qualified: boolean; state: string }
export interface CountryDef { code: string; name: string; slug: string; aliases: string[]; currency: string; states: StateDef[]; cities: CityDef[] }
export const REGION_ALIASES: Record<string, string[]> = {"IN:ncr": ["ncr", "delhi ncr", "delhi-ncr", "national capital region", "delhi/ncr"], "IN:mmr": ["mmr", "mumbai metropolitan region", "mumbai region"], "US:bayarea": ["bay area", "sf bay area", "san francisco bay area", "silicon valley"], "DE:rhine-ruhr": ["rhine-ruhr", "ruhr area", "rhein-ruhr", "ruhrgebiet"]};

const slugify = (s: string) => s.toLowerCase().normalize("NFKD").replace(/[\u0300-\u036f]/g, "").replace(/&/g, "and").replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "");
const st = (name: string, aliases: string[] = [], codes: string[] = []): StateDef => ({ slug: slugify(name), name, aliases, codes });
const parse = (state: string, lines: string[]): CityDef[] => lines.map((l) => {
  const [name, aliases = "", region = "", flags = ""] = l.split("|").map((s) => s.trim());
  return { name, aliases: aliases.split(",").map((s) => s.trim()).filter(Boolean), region: region || name.toLowerCase(), minor: flags.includes("m"), qualified: flags.includes("q"), state: slugify(state) };
});
const C = (code: string, name: string, slug: string, currency: string, aliases: string[], states: StateDef[], byState: Record<string, string[]>): CountryDef =>
  ({ code, name, slug, aliases, currency, states, cities: Object.entries(byState).flatMap(([s, lines]) => parse(s, lines)) });

export const COUNTRIES: CountryDef[] = [

  C("IN", "India", "india", "INR", ["india", "bharat", "republic of india"], [
    st("Andhra Pradesh", ["andhra"], ["AP"]), st("Arunachal Pradesh"), st("Assam", [], ["AS"]), st("Bihar", [], ["BR"]), st("Chhattisgarh", ["chattisgarh"], ["CG"]), st("Goa", [], ["GA"]), st("Gujarat", [], ["GJ"]), st("Haryana", [], ["HR"]), st("Himachal Pradesh", ["himachal"], ["HP"]), st("Jharkhand", [], ["JH"]), st("Karnataka", [], ["KA"]), st("Kerala", [], ["KL"]), st("Madhya Pradesh", [], ["MP"]), st("Maharashtra", [], ["MH"]), st("Manipur"), st("Meghalaya"), st("Mizoram"), st("Nagaland"), st("Odisha", ["orissa"], ["OD", "OR"]), st("Punjab", [], ["PB"]), st("Rajasthan", [], ["RJ"]), st("Sikkim"), st("Tamil Nadu", ["tamilnadu"], ["TN"]), st("Telangana", [], ["TS", "TG"]), st("Tripura"), st("Uttar Pradesh", [], ["UP"]), st("Uttarakhand", ["uttaranchal"]), st("West Bengal", ["bengal"], ["WB"]), st("Andaman and Nicobar Islands", ["andaman", "nicobar"]), st("Chandigarh", [], ["CH"]), st("Dadra and Nagar Haveli and Daman and Diu", ["dadra", "nagar haveli", "daman and diu"]), st("Delhi", ["nct of delhi", "national capital territory of delhi", "new delhi"], ["DL"]), st("Jammu and Kashmir", ["j&k", "jammu kashmir", "jammu & kashmir"], ["JK"]), st("Ladakh"), st("Lakshadweep"), st("Puducherry", ["pondicherry"], ["PY"])], {
    "Andhra Pradesh": ["Visakhapatnam|Vizag||", "Vijayawada|||m", "Guntur", "Nellore|||m", "Tirupati", "Kakinada|||m", "Rajahmundry|Rajamahendravaram||m", "Kurnool|||m", "Anantapur|||m", "Amaravati|||m"],
    "Arunachal Pradesh": ["Itanagar|||m"],
    "Assam": ["Guwahati|||m", "Dibrugarh|||m", "Silchar|||m", "Jorhat|||m"],
    "Bihar": ["Patna", "Gaya|||m", "Bhagalpur|||m", "Muzaffarpur|||m", "Darbhanga|||m"],
    "Chhattisgarh": ["Raipur|||m", "Bilaspur|||m", "Bhilai|Durg||m"],
    "Goa": ["Goa|Panaji,Panjim,Margao,Vasco da Gama,Mapusa,Porvorim||"],
    "Gujarat": ["Ahmedabad|GIFT City|gj|", "Gandhinagar||gj|m", "Vadodara|Baroda|gj|m", "Surat", "Rajkot", "Bhavnagar|||m", "Jamnagar|||m", "Junagadh|||m", "Anand|||m", "Bharuch|||m", "Morbi|||m", "Mehsana|||m", "Vapi|||m", "Gandhidham|||m"],
    "Haryana": ["Gurgaon|Gurugram,Cyber City,Udyog Vihar,Golf Course Road,Sohna Road|ncr|", "Faridabad||ncr|m", "Panchkula|Zirakpur|tricity|m", "Panipat|||m", "Karnal|||m", "Rohtak|||m", "Hisar|||m", "Ambala|||m", "Sonipat|Sonepat||m"],
    "Himachal Pradesh": ["Shimla", "Solan|Baddi,Parwanoo||m", "Mandi|||m"],
    "Jharkhand": ["Ranchi|||m", "Jamshedpur|Tata Nagar||", "Dhanbad|||m", "Bokaro|Bokaro Steel City||m"],
    "Karnataka": ["Bengaluru|Bangalore,Bengalooru,Whitefield,Electronic City,Koramangala,HSR Layout,Indiranagar,Marathahalli,Manyata,Bellandur,Sarjapur|blr|", "Mysuru|Mysore||m", "Mangaluru|Mangalore||m", "Hubballi|Hubli,Dharwad,Hubli Dharwad||", "Belagavi|Belgaum||", "Kalaburagi|Gulbarga||m", "Davangere|||m", "Ballari|Bellary||m", "Shivamogga|Shimoga||m", "Tumakuru|Tumkur||m"],
    "Kerala": ["Kochi|Cochin,Ernakulam,Kakkanad,Infopark|kerala|", "Thiruvananthapuram|Trivandrum,Technopark|kerala|m", "Kozhikode|Calicut||", "Thrissur|Trichur||", "Kollam|Quilon||m", "Kannur|||m", "Alappuzha|Alleppey||m", "Palakkad|Palghat||m", "Kottayam|||m"],
    "Madhya Pradesh": ["Indore", "Bhopal", "Gwalior", "Jabalpur", "Ujjain|||m", "Sagar|||m", "Rewa|||m"],
    "Maharashtra": ["Mumbai|Bombay,Andheri,Powai,Bandra,Lower Parel,BKC,Malad,Goregaon,Worli,Kurla,Vikhroli|mmr|", "Navi Mumbai|Vashi,Belapur,Airoli,Kharghar|mmr|m", "Thane||mmr|m", "Pune|Pimpri Chinchwad,Pimpri,Hinjewadi,Kharadi,Hadapsar,Baner,Wakad,Magarpatta||", "Nagpur", "Nashik|||m", "Aurangabad|Chhatrapati Sambhajinagar,Sambhajinagar||", "Solapur", "Kolhapur|||m", "Amravati|||m", "Nanded|||m", "Sangli|||m", "Jalgaon|||m", "Akola|||m", "Latur|||m", "Ahmednagar|Ahilyanagar||m"],
    "Manipur": ["Imphal"],
    "Meghalaya": ["Shillong"],
    "Mizoram": ["Aizawl|||m"],
    "Nagaland": ["Kohima|||m"],
    "Odisha": ["Bhubaneswar", "Cuttack", "Rourkela|||m", "Berhampur|Brahmapur||m", "Sambalpur|||m"],
    "Punjab": ["Mohali|SAS Nagar|tricity|m", "Ludhiana|||m", "Amritsar|||m", "Jalandhar", "Patiala|||m", "Bathinda|||m"],
    "Rajasthan": ["Jaipur", "Jodhpur|||m", "Udaipur|||m", "Kota", "Ajmer|||m", "Bikaner|||m", "Alwar|Bhiwadi||m", "Bhilwara|||m", "Sikar|||m"],
    "Sikkim": ["Gangtok|||m"],
    "Tamil Nadu": ["Chennai|Madras,OMR,Guindy,Sholinganallur,Tidel Park,Siruseri|chn|", "Coimbatore", "Madurai|||m", "Tiruchirappalli|Trichy,Tiruchi||", "Salem", "Tirunelveli|||m", "Erode|||m", "Tiruppur|Tirupur||", "Vellore|||m", "Hosur", "Thoothukudi|Tuticorin||m", "Thanjavur|Tanjore||m", "Kanchipuram|Sriperumbudur,Oragadam||m"],
    "Telangana": ["Hyderabad|Secunderabad,Hitech City,Hi Tech City,Gachibowli,Madhapur,Kondapur|hyd|", "Warangal", "Karimnagar|||m", "Nizamabad|||m", "Khammam|||m"],
    "Tripura": ["Agartala"],
    "Uttar Pradesh": ["Noida|Greater Noida,Noida Extension,Sector 62,Sector 63|ncr|", "Ghaziabad|Indirapuram,Vaishali|ncr|m", "Lucknow", "Kanpur|||m", "Agra|||m", "Varanasi|Benares,Banaras,Kashi||", "Prayagraj|Allahabad||", "Meerut", "Bareilly|||m", "Aligarh|||m", "Moradabad|||m", "Gorakhpur|||m", "Saharanpur|||m", "Jhansi|||m", "Mathura|Vrindavan||m"],
    "Uttarakhand": ["Dehradun|||m", "Haridwar|||m", "Roorkee|||m", "Haldwani|||m", "Rishikesh|||m"],
    "West Bengal": ["Kolkata|Calcutta,Salt Lake,Howrah|kol|", "Durgapur", "Asansol|||m", "Siliguri", "Kharagpur|||m"],
    "Andaman and Nicobar Islands": ["Port Blair|||m"],
    "Chandigarh": ["Chandigarh||tricity|"],
    "Dadra and Nagar Haveli and Daman and Diu": ["Silvassa|||m", "Daman|||m"],
    "Delhi": ["Delhi|New Delhi,South Delhi,North Delhi,East Delhi,West Delhi,Central Delhi,Connaught Place,Nehru Place,Okhla,Saket,Dwarka,Rohini,Janakpuri,Karol Bagh,Pitampura,Vasant Kunj,Mayur Vihar,Laxmi Nagar,Shahdara,Najafgarh|ncr|"],
    "Jammu and Kashmir": ["Srinagar", "Jammu"],
    "Ladakh": ["Leh|||m"],
    "Puducherry": ["Puducherry|Pondicherry,Pondy||"],
  }),
  C("US", "United States", "united-states", "USD", ["usa", "united states", "united states of america", "u s a", "america"], [
    st("Alabama", [], ["AL"]), st("Alaska", [], ["AK"]), st("Arizona", [], ["AZ"]), st("Arkansas", [], ["AR"]), st("California", ["calif"], ["CA"]), st("Colorado", [], ["CO"]), st("Connecticut", [], ["CT"]), st("Delaware", [], ["DE"]), st("District of Columbia", ["washington dc", "washington d c", "dc"], ["DC"]), st("Florida", [], ["FL"]), st("Georgia", [], ["GA"]), st("Hawaii", [], ["HI"]), st("Idaho", [], ["ID"]), st("Illinois", [], ["IL"]), st("Indiana", [], ["IN"]), st("Iowa", [], ["IA"]), st("Kansas", [], ["KS"]), st("Kentucky", [], ["KY"]), st("Louisiana", [], ["LA"]), st("Maine", [], ["ME"]), st("Maryland", [], ["MD"]), st("Massachusetts", [], ["MA"]), st("Michigan", [], ["MI"]), st("Minnesota", [], ["MN"]), st("Mississippi", [], ["MS"]), st("Missouri", [], ["MO"]), st("Montana", [], ["MT"]), st("Nebraska", [], ["NE"]), st("Nevada", [], ["NV"]), st("New Hampshire", [], ["NH"]), st("New Jersey", [], ["NJ"]), st("New Mexico", [], ["NM"]), st("New York", [], ["NY"]), st("North Carolina", [], ["NC"]), st("North Dakota", [], ["ND"]), st("Ohio", [], ["OH"]), st("Oklahoma", [], ["OK"]), st("Oregon", [], ["OR"]), st("Pennsylvania", [], ["PA"]), st("Rhode Island", [], ["RI"]), st("South Carolina", [], ["SC"]), st("South Dakota", [], ["SD"]), st("Tennessee", [], ["TN"]), st("Texas", [], ["TX"]), st("Utah", [], ["UT"]), st("Vermont", [], ["VT"]), st("Virginia", [], ["VA"]), st("Washington", [], ["WA"]), st("West Virginia", [], ["WV"]), st("Wisconsin", [], ["WI"]), st("Wyoming", [], ["WY"])], {
    "Alabama": ["Birmingham|Birmingham AL,Birmingham Alabama||mq", "Huntsville|||m"],
    "Alaska": ["Anchorage|||m"],
    "Arizona": ["Phoenix|Scottsdale,Tempe|phx|", "Tucson"],
    "Arkansas": ["Little Rock|||m", "Bentonville|||m"],
    "California": ["San Francisco|SF,South San Francisco|bayarea|", "San Jose|Santa Clara,Sunnyvale,Mountain View,Cupertino,Palo Alto,Menlo Park,Redwood City,Fremont,Oakland|bayarea|", "Los Angeles|LA,Santa Monica,Pasadena,Irvine|la|", "San Diego||sd|", "Sacramento", "Fresno|||m", "Long Beach|||m", "Bakersfield|||m", "Riverside|Riverside CA||mq", "Anaheim|||m", "Santa Barbara|||m", "San Mateo|||m"],
    "Colorado": ["Denver|Boulder|den|", "Colorado Springs|||m", "Fort Collins|||m"],
    "Connecticut": ["Hartford", "Stamford|||m", "New Haven|||m"],
    "Delaware": ["Wilmington|Wilmington DE,Wilmington Delaware||mq"],
    "District of Columbia": ["Washington DC|Washington D.C.,DC,Arlington VA,Reston,McLean|dc|"],
    "Florida": ["Miami|Fort Lauderdale,Brickell|mia|", "Orlando", "Tampa", "Jacksonville|||m", "Boca Raton|||m", "St. Petersburg|St. Petersburg FL,Saint Petersburg FL,St Petersburg Florida||mq"],
    "Georgia": ["Atlanta||atl|", "Savannah|||m", "Alpharetta|||m"],
    "Hawaii": ["Honolulu"],
    "Idaho": ["Boise"],
    "Illinois": ["Chicago||chi|", "Naperville|||m"],
    "Indiana": ["Indianapolis"],
    "Iowa": ["Des Moines|||", "Cedar Rapids|||m"],
    "Kansas": ["Wichita|||m", "Overland Park|||m"],
    "Kentucky": ["Louisville|||", "Lexington|Lexington KY,Lexington Kentucky||mq"],
    "Louisiana": ["New Orleans", "Baton Rouge|||m"],
    "Maine": ["Portland ME|Portland ME,Portland Maine||mq"],
    "Maryland": ["Baltimore", "Bethesda|||m", "Rockville|||m", "Columbia MD|Columbia MD,Columbia Maryland||mq"],
    "Massachusetts": ["Boston|Cambridge MA,Somerville|bos|", "Worcester|Worcester MA||mq", "Waltham|||m"],
    "Michigan": ["Detroit||det|", "Ann Arbor|||m", "Grand Rapids|||m"],
    "Minnesota": ["Minneapolis||msp|", "St. Paul|St Paul MN,Saint Paul MN,St. Paul MN||mq", "Eden Prairie|||m"],
    "Mississippi": ["Jackson|Jackson MS||mq"],
    "Missouri": ["Kansas City|||", "St. Louis|Saint Louis,St Louis||"],
    "Montana": ["Bozeman|||m"],
    "Nebraska": ["Omaha", "Lincoln|Lincoln NE,Lincoln Nebraska||mq"],
    "Nevada": ["Las Vegas", "Reno|||m", "Henderson|Henderson NV||mq"],
    "New Hampshire": ["Manchester|Manchester NH,Manchester New Hampshire||mq"],
    "New Jersey": ["Newark|Newark NJ,Newark New Jersey||mq", "Princeton|Princeton NJ||mq", "Edison|Edison NJ||mq"],
    "New Mexico": ["Albuquerque"],
    "New York": ["New York|New York City,NYC,Manhattan,Brooklyn,Queens,Bronx,Jersey City,Hoboken|nyc|", "Buffalo|Buffalo NY||q", "Rochester|Rochester NY||mq", "Albany|Albany NY||mq", "Syracuse|||m"],
    "North Carolina": ["Raleigh|Durham,Research Triangle|rdu|", "Charlotte||clt|", "Greensboro|||m"],
    "North Dakota": ["Fargo|||m"],
    "Ohio": ["Columbus|Columbus OH,Columbus Ohio||q", "Cleveland", "Cincinnati", "Dayton|||m"],
    "Oklahoma": ["Oklahoma City|OKC||", "Tulsa|||m"],
    "Oregon": ["Portland|Portland OR,Portland Oregon|pdx|q", "Eugene|||m", "Beaverton|||m"],
    "Pennsylvania": ["Philadelphia|Philly|phl|", "Pittsburgh", "Harrisburg|||m"],
    "Rhode Island": ["Providence"],
    "South Carolina": ["Charleston|Charleston SC||mq", "Greenville|Greenville SC||mq"],
    "South Dakota": ["Sioux Falls|||m"],
    "Tennessee": ["Nashville||bna|", "Memphis", "Knoxville|||m", "Chattanooga|||m"],
    "Texas": ["Houston||hou|", "Dallas|Plano,Irving,Fort Worth|dfw|", "Austin|Round Rock|aus|", "San Antonio", "El Paso|||m"],
    "Utah": ["Salt Lake City||slc|", "Provo|Lehi,Orem||m"],
    "Vermont": ["Burlington|Burlington VT||mq"],
    "Virginia": ["Richmond|Richmond VA,Richmond Virginia||q", "Virginia Beach|||m", "Norfolk|Norfolk VA||mq"],
    "Washington": ["Seattle|Bellevue,Redmond,Kirkland|sea|", "Spokane|||m", "Tacoma|||m"],
    "West Virginia": ["Charleston WV|Charleston WV,Charleston West Virginia||mq"],
    "Wisconsin": ["Milwaukee", "Madison|Madison WI,Madison Wisconsin||q", "Green Bay|||m"],
    "Wyoming": ["Cheyenne|||m"],
  }),
  C("GB", "United Kingdom", "united-kingdom", "GBP", ["united kingdom", "uk", "great britain", "england", "scotland", "wales", "northern ireland", "britain"], [
    st("England"), st("Scotland"), st("Wales", ["cymru"]), st("Northern Ireland", ["n ireland"], ["NI"])], {
    "England": ["London|Greater London,City of London,Canary Wharf|lon|", "Manchester||man|", "Birmingham||bhx|", "Leeds||lds|", "Bristol||bri|", "Liverpool||lpl|", "Cambridge||cam|", "Oxford||oxf|", "Sheffield||shf|", "Newcastle upon Tyne|Newcastle||", "Nottingham||ntg|", "Reading||rdg|", "Southampton|||m", "Brighton|Brighton and Hove||", "Leicester|||", "Coventry|||", "Milton Keynes|||", "Bath|Bath UK||mq", "York|York UK,York England||mq", "Derby|Derby UK||mq", "Exeter|||m", "Norwich|||m", "Plymouth|Plymouth UK||mq", "Portsmouth|Portsmouth UK||mq", "Slough|||m", "Guildford|||m", "Swindon|||m", "Wolverhampton|||m"],
    "Scotland": ["Edinburgh||edi|", "Glasgow||gla|", "Aberdeen|Aberdeen Scotland||", "Dundee|||m"],
    "Wales": ["Cardiff||cwl|", "Swansea|||m"],
    "Northern Ireland": ["Belfast||bfs|"],
  }),
  C("CA", "Canada", "canada", "CAD", ["canada"], [
    st("Alberta", [], ["AB"]), st("British Columbia", ["b c"], ["BC"]), st("Manitoba", [], ["MB"]), st("New Brunswick", [], ["NB"]), st("Newfoundland and Labrador", ["newfoundland"], ["NL"]), st("Nova Scotia", [], ["NS"]), st("Ontario", [], ["ON"]), st("Prince Edward Island", ["pei"], ["PE", "PEI"]), st("Quebec", ["québec"], ["QC"]), st("Saskatchewan", [], ["SK"]), st("Northwest Territories", [], ["NT"]), st("Nunavut", [], ["NU"]), st("Yukon", [], ["YT"])], {
    "Alberta": ["Calgary||yyc|", "Edmonton||yeg|"],
    "British Columbia": ["Vancouver|Burnaby,Richmond BC,Surrey BC|yvr|", "Victoria BC|Victoria BC,Victoria British Columbia||q", "Surrey|Surrey BC||mq", "Burnaby|||m", "Richmond BC|Richmond BC,Richmond British Columbia||mq", "Kelowna|||m"],
    "Manitoba": ["Winnipeg||yww|"],
    "New Brunswick": ["Fredericton|||m"],
    "Newfoundland and Labrador": ["St. John's|St Johns NL,St. John's NL,St Johns Newfoundland||mq"],
    "Nova Scotia": ["Halifax||yhz|"],
    "Ontario": ["Toronto|GTA,Greater Toronto Area,North York,Scarborough|gta|", "Mississauga|Brampton,Markham,Vaughan|gta|", "Ottawa|Kanata|yow|", "Waterloo|Kitchener,Cambridge ON|kw|", "Hamilton|Hamilton ON,Hamilton Ontario||mq", "London ON|London ON,London Ontario||mq", "Kitchener|||m", "Markham|||m", "Brampton|||m", "Oakville|||m", "Windsor|Windsor ON,Windsor Ontario||mq"],
    "Prince Edward Island": ["Charlottetown|||m"],
    "Quebec": ["Montreal|Montréal|yul|", "Quebec City|Québec|yqb|", "Gatineau|||m", "Laval|||m"],
    "Saskatchewan": ["Saskatoon|||m", "Regina|||m"],
  }),
  C("AU", "Australia", "australia", "AUD", ["australia"], [
    st("New South Wales", [], ["NSW"]), st("Victoria", [], ["VIC"]), st("Queensland", [], ["QLD"]), st("Western Australia", [], ["WA"]), st("South Australia", [], ["SA"]), st("Tasmania", [], ["TAS"]), st("Australian Capital Territory", [], ["ACT"]), st("Northern Territory", [], ["NT"])], {
    "New South Wales": ["Sydney|Parramatta,North Sydney,Macquarie Park|syd|", "Newcastle||ntl|", "Wollongong||wol|m", "Parramatta|||m"],
    "Victoria": ["Melbourne|Docklands,Southbank|mel|", "Geelong||gee|m", "Ballarat|||m", "Bendigo|||m"],
    "Queensland": ["Brisbane||bne|", "Gold Coast||gc|", "Sunshine Coast|||m", "Townsville|||m", "Cairns|||m", "Toowoomba|||m"],
    "Western Australia": ["Perth||per|"],
    "South Australia": ["Adelaide||adl|"],
    "Tasmania": ["Hobart||hba|", "Launceston|||m"],
    "Australian Capital Territory": ["Canberra||cbr|"],
    "Northern Territory": ["Darwin||drw|"],
  }),
  C("DE", "Germany", "germany", "EUR", ["germany", "deutschland"], [
    st("Baden-Württemberg", ["baden wurttemberg"], ["BW"]), st("Bavaria", ["bayern"], ["BY"]), st("Berlin", [], ["BE"]), st("Brandenburg", [], ["BB"]), st("Bremen", [], ["HB"]), st("Hamburg", [], ["HH"]), st("Hesse", ["hessen"], ["HE"]), st("Mecklenburg-Vorpommern", ["mecklenburg western pomerania"], ["MV"]), st("Lower Saxony", ["niedersachsen"], ["NI"]), st("North Rhine-Westphalia", ["nordrhein westfalen", "nrw"], ["NW"]), st("Rhineland-Palatinate", ["rheinland pfalz"], ["RP"]), st("Saarland", [], ["SL"]), st("Saxony", ["sachsen"], ["SN"]), st("Saxony-Anhalt", ["sachsen anhalt"], ["ST"]), st("Schleswig-Holstein", [], ["SH"]), st("Thuringia", ["thuringen", "thüringen"], ["TH"])], {
    "Baden-Württemberg": ["Stuttgart||str|", "Karlsruhe||ka|", "Mannheim|Heidelberg|ma|", "Freiburg|Freiburg im Breisgau||m", "Heidelberg|||m", "Ulm|||m", "Walldorf|||m", "Böblingen|Boeblingen||m"],
    "Bavaria": ["Munich|München,Muenchen|muc|", "Nuremberg|Nürnberg,Nurnberg|nue|", "Augsburg|||m", "Regensburg|||m", "Würzburg|Wurzburg||m", "Ingolstadt|||m"],
    "Berlin": ["Berlin||ber|"],
    "Brandenburg": ["Potsdam|||m"],
    "Bremen": ["Bremen||bre|"],
    "Hamburg": ["Hamburg||ham|"],
    "Hesse": ["Frankfurt|Frankfurt am Main|fra|", "Wiesbaden|||m", "Darmstadt|||m", "Kassel|||m"],
    "Mecklenburg-Vorpommern": ["Rostock|||m"],
    "Lower Saxony": ["Hannover|Hanover|haj|", "Braunschweig|Brunswick||m", "Wolfsburg|||m"],
    "North Rhine-Westphalia": ["Cologne|Köln,Koeln|rhine-ruhr|", "Düsseldorf|Dusseldorf,Duesseldorf|rhine-ruhr|", "Essen||rhine-ruhr|", "Dortmund||rhine-ruhr|", "Bonn||rhine-ruhr|", "Münster|Munster||m", "Aachen|||m", "Bochum|||m", "Wuppertal|||m", "Bielefeld|||m"],
    "Rhineland-Palatinate": ["Mainz|Wiesbaden|fra|m"],
    "Saarland": ["Saarbrücken|Saarbrucken||m"],
    "Saxony": ["Leipzig||lej|", "Dresden||drs|", "Chemnitz|||m"],
    "Saxony-Anhalt": ["Magdeburg|||m"],
    "Schleswig-Holstein": ["Kiel|||m", "Lübeck|Lubeck||m"],
    "Thuringia": ["Erfurt|||m", "Jena|||m"],
  }),
  C("SG", "Singapore", "singapore", "SGD", ["singapore", "republic of singapore"], [
    st("Singapore")], {
    "Singapore": ["Singapore|Raffles Place,Marina Bay,One North,Jurong,Jurong East,Changi,Tampines,Woodlands,Paya Lebar,Tai Seng,Kallang,Orchard,Central Singapore,CBD|sg|"],
  }),
  C("AE", "United Arab Emirates", "uae", "AED", ["uae", "united arab emirates", "emirates", "u a e"], [
    st("Abu Dhabi", ["abu dhabi emirate"]), st("Dubai"), st("Sharjah"), st("Ajman"), st("Umm Al Quwain", ["umm al qaiwain"]), st("Ras Al Khaimah", ["rak"]), st("Fujairah")], {
    "Abu Dhabi": ["Abu Dhabi|Masdar City,Al Reem Island,Mussafah|auh|", "Al Ain||aan|"],
    "Dubai": ["Dubai|Dubai Marina,Business Bay,Downtown Dubai,JLT,Deira,Jebel Ali,Dubai Silicon Oasis,DIFC,Al Quoz|dxb|"],
    "Sharjah": ["Sharjah||dxb|"],
    "Ajman": ["Ajman||dxb|"],
    "Umm Al Quwain": ["Umm Al Quwain|UAQ||m"],
    "Ras Al Khaimah": ["Ras Al Khaimah|RAK|rak|"],
    "Fujairah": ["Fujairah||fuj|"],
  }),
  C("SA", "Saudi Arabia", "saudi-arabia", "SAR", ["saudi arabia", "saudi", "ksa", "kingdom of saudi arabia"], [
    st("Riyadh Region", ["riyadh province"]), st("Makkah Region", ["mecca region", "makkah province"]), st("Madinah Region", ["medina region"]), st("Eastern Province", ["ash sharqiyah"]), st("Asir", ["aseer"]), st("Tabuk Region"), st("Qassim", ["al qassim", "qasim"]), st("Hail Region"), st("Northern Borders"), st("Jazan", ["jizan"]), st("Najran"), st("Al Bahah", ["al baha"]), st("Al Jawf")], {
    "Riyadh Region": ["Riyadh|Ar Riyadh|ruh|", "Al Kharj|||m"],
    "Makkah Region": ["Jeddah|Jiddah|jed|", "Mecca|Makkah||", "Taif|||m"],
    "Madinah Region": ["Medina|Madinah||", "Yanbu|Yanbu Al Sinaiyah||m"],
    "Eastern Province": ["Dammam|Eastern Province|east|", "Khobar|Al Khobar|east|", "Dhahran||east|", "Jubail||east|m", "Hofuf|Al Hofuf,Al Ahsa||m"],
    "Asir": ["Abha|||m", "Khamis Mushait|||m"],
    "Tabuk Region": ["NEOM|Tabuk||"],
    "Qassim": ["Buraydah|Buraidah||m"],
    "Hail Region": ["Hail|Ha'il||m"],
    "Jazan": ["Jazan|Jizan||m"],
    "Najran": ["Najran|||m"],
  }),
  C("PK", "Pakistan", "pakistan", "PKR", ["pakistan"], [
    st("Punjab", [], ["PB"]), st("Sindh", ["sind"]), st("Khyber Pakhtunkhwa", ["kpk", "k p k", "nwfp"], ["KP"]), st("Balochistan", ["baluchistan"], ["BA"]), st("Islamabad Capital Territory", ["ict"]), st("Azad Jammu and Kashmir", ["ajk", "azad kashmir"]), st("Gilgit-Baltistan", ["gilgit baltistan"])], {
    "Punjab": ["Lahore||lhr|", "Rawalpindi|Pindi|isb|", "Faisalabad|Lyallpur|fsd|", "Multan||mux|", "Sialkot||skt|", "Gujranwala||guj|", "Sargodha||sgd|m", "Bahawalpur|||m", "Gujrat|||m", "Jhelum|||m", "Sahiwal|||m", "Rahim Yar Khan|||m"],
    "Sindh": ["Karachi|Karāchi|khi|", "Hyderabad|Hyderabad Sindh,Hyderabad Pakistan|hyd|q", "Sukkur|||m"],
    "Khyber Pakhtunkhwa": ["Peshawar||pew|", "Abbottabad|||m", "Mardan|||m"],
    "Balochistan": ["Quetta||uet|"],
    "Islamabad Capital Territory": ["Islamabad|ISB|isb|"],
    "Azad Jammu and Kashmir": ["Muzaffarabad|||m", "Mirpur|||m"],
    "Gilgit-Baltistan": ["Gilgit|||m"],
  }),
];
