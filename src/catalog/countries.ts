/**
 * Countries and their popular cities. A city line is  "Name | alias1, alias2 | region | flags"
 *   region  = cities of the same region count as "nearby" (Noida is nearby Delhi)
 *   flags   = m  -> minor city: used for matching only, not listed in sitemap combinations
 */
export interface CityDef { name: string; aliases: string[]; region: string; minor: boolean }
export interface CountryDef { code: string; name: string; slug: string; aliases: string[]; currency: string; cities: CityDef[] }
export const REGION_ALIASES: Record<string, string[]> = {
  "IN:ncr": ["ncr", "delhi ncr", "delhi-ncr", "national capital region", "delhi/ncr"],
  "IN:mmr": ["mmr", "mumbai metropolitan region", "mumbai region"],
  "US:bayarea": ["bay area", "sf bay area", "san francisco bay area", "silicon valley"],
  "DE:rhine-ruhr": ["rhine-ruhr", "ruhr area", "rhein-ruhr", "ruhrgebiet"],
};

const parse = (lines: string[]): CityDef[] => lines.map((l) => {
  const [name, aliases = "", region = "", flags = ""] = l.split("|").map((s) => s.trim());
  return { name, aliases: aliases.split(",").map((s) => s.trim()).filter(Boolean), region: region || name.toLowerCase(), minor: flags.includes("m") };
});
const C = (code: string, name: string, slug: string, currency: string, aliases: string[], cities: string[]): CountryDef => ({ code, name, slug, aliases, currency, cities: parse(cities) });

export const COUNTRIES: CountryDef[] = [
  C("IN", "India", "india", "INR", ["india", "bharat", "republic of india"], [
    "Delhi|New Delhi,South Delhi,North Delhi,East Delhi,West Delhi,Central Delhi,Connaught Place,Nehru Place,Okhla,Saket,Dwarka,Rohini,Janakpuri,Karol Bagh,Pitampura,Vasant Kunj,Mayur Vihar,Laxmi Nagar,Shahdara,Najafgarh|ncr",
    "Noida|Greater Noida,Noida Extension,Sector 62,Sector 63|ncr", "Gurgaon|Gurugram,Cyber City,Udyog Vihar,Golf Course Road,Sohna Road|ncr",
    "Ghaziabad|Indirapuram,Vaishali|ncr|m", "Faridabad||ncr|m",
    "Bengaluru|Bangalore,Bengalooru,Whitefield,Electronic City,Koramangala,HSR Layout,Indiranagar,Marathahalli,Manyata,Bellandur,Sarjapur|blr",
    "Mumbai|Bombay,Andheri,Powai,Bandra,Lower Parel,BKC,Malad,Goregaon,Worli,Kurla,Vikhroli|mmr", "Navi Mumbai|Vashi,Belapur,Airoli,Kharghar|mmr|m", "Thane||mmr|m",
    "Pune|Pimpri Chinchwad,Pimpri,Hinjewadi,Kharadi,Hadapsar,Baner,Wakad,Magarpatta|pune", "Hyderabad|Secunderabad,Hitech City,Hi Tech City,Gachibowli,Madhapur,Kondapur|hyd",
    "Chennai|Madras,OMR,Guindy,Sholinganallur,Tidel Park,Siruseri|chn", "Kolkata|Calcutta,Salt Lake,Howrah|kol", "Ahmedabad|GIFT City|gj", "Gandhinagar||gj|m", "Vadodara|Baroda|gj|m",
    "Jaipur", "Chandigarh||tricity", "Mohali|SAS Nagar|tricity|m", "Panchkula|Zirakpur|tricity|m", "Lucknow", "Indore", "Kochi|Cochin,Ernakulam,Kakkanad,Infopark|kerala",
    "Thiruvananthapuram|Trivandrum,Technopark|kerala|m", "Coimbatore", "Nagpur", "Bhopal", "Surat", "Visakhapatnam|Vizag", "Bhubaneswar", "Patna", "Nashik|||m", "Mysuru|Mysore||m", "Mangaluru|Mangalore||m",
    "Madurai|||m", "Vijayawada|||m", "Ranchi|||m", "Raipur|||m", "Guwahati|||m", "Dehradun|||m", "Ludhiana|||m", "Amritsar|||m", "Kanpur|||m", "Agra|||m", "Jodhpur|||m", "Udaipur|||m"]),
  C("US", "United States", "united-states", "USD", ["usa", "united states", "united states of america", "u s a", "america"], [
    "New York|New York City,NYC,Manhattan,Brooklyn,Queens,Bronx,Jersey City,Hoboken|nyc", "San Francisco|SF,South San Francisco|bayarea", "San Jose|Santa Clara,Sunnyvale,Mountain View,Cupertino,Palo Alto,Menlo Park,Redwood City,Fremont,Oakland|bayarea",
    "Los Angeles|LA,Santa Monica,Pasadena,Irvine|la", "Chicago||chi", "Houston||hou", "Dallas|Plano,Irving,Fort Worth|dfw", "Austin|Round Rock|aus", "Seattle|Bellevue,Redmond,Kirkland|sea", "Boston|Cambridge MA,Somerville|bos",
    "Atlanta||atl", "Washington DC|Washington D.C.,DC,Arlington VA,Reston,McLean|dc", "Denver|Boulder|den", "Miami|Fort Lauderdale,Brickell|mia", "Phoenix|Scottsdale,Tempe|phx", "San Diego||sd", "Philadelphia|Philly|phl", "Portland||pdx", "Raleigh|Durham,Research Triangle|rdu", "Minneapolis||msp", "Detroit||det", "Salt Lake City||slc", "Nashville||bna", "Charlotte||clt"]),
  C("AE", "United Arab Emirates", "uae", "AED", ["uae", "united arab emirates", "emirates", "u a e"], [
    "Dubai|Dubai Marina,Business Bay,Downtown Dubai,JLT,Deira,Jebel Ali,Dubai Silicon Oasis,DIFC,Al Quoz|dxb", "Abu Dhabi|Masdar City,Al Reem Island,Mussafah|auh", "Sharjah||dxb", "Ajman||dxb", "Ras Al Khaimah|RAK|rak", "Al Ain||aan", "Fujairah||fuj"]),
  C("SA", "Saudi Arabia", "saudi-arabia", "SAR", ["saudi arabia", "saudi", "ksa", "kingdom of saudi arabia"], [
    "Riyadh|Ar Riyadh|ruh", "Jeddah|Jiddah|jed", "Dammam|Eastern Province|east", "Khobar|Al Khobar|east", "Dhahran||east", "Jubail||east|m", "Mecca|Makkah|mecca", "Medina|Madinah|medina", "NEOM|Tabuk|neom", "Abha||abha|m", "Taif||taif|m"]),
  C("RU", "Russia", "russia", "RUB", ["russia", "russian federation", "россия", "российская федерация"], [
    "Moscow|Москва,Moskva|msk", "Saint Petersburg|Санкт-Петербург,St Petersburg,Saint-Petersburg,SPb,Питер,Sankt-Peterburg|spb", "Novosibirsk|Новосибирск|nsk", "Yekaterinburg|Екатеринбург,Ekaterinburg|ekb", "Kazan|Казань|kzn", "Nizhny Novgorod|Нижний Новгород|nn",
    "Krasnodar|Краснодар|krd", "Samara|Самара|sam", "Rostov-on-Don|Ростов-на-Дону,Rostov|rnd", "Ufa|Уфа|ufa", "Chelyabinsk|Челябинск|chel", "Voronezh|Воронеж|vor", "Perm|Пермь|perm", "Sochi|Сочи|sochi", "Kaliningrad|Калининград|kgd", "Vladivostok|Владивосток|vvo"]),
  C("SG", "Singapore", "singapore", "SGD", ["singapore", "republic of singapore"], [
    "Singapore|Raffles Place,Marina Bay,One North,Jurong,Jurong East,Changi,Tampines,Woodlands,Paya Lebar,Tai Seng,Kallang,Orchard,Central Singapore,CBD|sg"]),
  C("UA", "Ukraine", "ukraine", "UAH", ["ukraine", "україна", "украина"], [
    "Kyiv|Київ,Kiev,Киев|kyiv", "Lviv|Львів,Lvov,Львов|lviv", "Kharkiv|Харків,Kharkov,Харьков|kharkiv", "Odesa|Одеса,Odessa,Одесса|odesa", "Dnipro|Дніпро,Dnepr,Dnipropetrovsk,Днепр|dnipro", "Zaporizhzhia|Запоріжжя,Zaporozhye|zp",
    "Vinnytsia|Вінниця|vin", "Chernivtsi|Чернівці|chv", "Ivano-Frankivsk|Івано-Франківськ|if", "Poltava|Полтава|pol", "Uzhhorod|Ужгород|uzh", "Ternopil|Тернопіль|ter"]),
  C("PK", "Pakistan", "pakistan", "PKR", ["pakistan"], [
    "Karachi|Karāchi|khi", "Lahore||lhr", "Islamabad|ISB|isb", "Rawalpindi|Pindi|isb", "Faisalabad|Lyallpur|fsd", "Multan||mux", "Peshawar||pew", "Quetta||uet", "Hyderabad|Hyderabad Sindh|hyd", "Sialkot||skt", "Gujranwala||guj", "Sargodha||sgd|m"]),
  C("DE", "Germany", "germany", "EUR", ["germany", "deutschland"], [
    "Berlin||ber", "Munich|München,Muenchen|muc", "Hamburg||ham", "Frankfurt|Frankfurt am Main|fra", "Cologne|Köln,Koeln|rhine-ruhr", "Stuttgart||str", "Düsseldorf|Dusseldorf,Duesseldorf|rhine-ruhr", "Leipzig||lej", "Dresden||drs", "Nuremberg|Nürnberg,Nurnberg|nue",
    "Hannover|Hanover|haj", "Bremen||bre", "Essen||rhine-ruhr", "Dortmund||rhine-ruhr", "Bonn||rhine-ruhr", "Karlsruhe||ka", "Mannheim|Heidelberg|ma", "Mainz|Wiesbaden|fra|m"]),
  C("AU", "Australia", "australia", "AUD", ["australia"], [
    "Sydney|Parramatta,North Sydney,Macquarie Park|syd", "Melbourne|Docklands,Southbank|mel", "Brisbane||bne", "Perth||per", "Adelaide||adl", "Canberra||cbr", "Gold Coast||gc", "Newcastle||ntl", "Hobart||hba", "Darwin||drw", "Wollongong||wol|m", "Geelong||gee|m"]),
  C("GB", "United Kingdom", "united-kingdom", "GBP", ["united kingdom", "uk", "great britain", "england", "scotland", "wales", "northern ireland", "britain"], [
    "London|Greater London,City of London,Canary Wharf|lon", "Manchester||man", "Birmingham||bhx", "Edinburgh||edi", "Glasgow||gla", "Leeds||lds", "Bristol||bri", "Liverpool||lpl", "Cambridge||cam", "Oxford||oxf", "Belfast||bfs", "Cardiff||cwl", "Sheffield||shf", "Newcastle upon Tyne|Newcastle||ncl", "Nottingham||ntg", "Reading||rdg"]),
  C("CA", "Canada", "canada", "CAD", ["canada"], [
    "Toronto|GTA,Greater Toronto Area,North York,Scarborough|gta", "Mississauga|Brampton,Markham,Vaughan|gta", "Vancouver|Burnaby,Richmond BC,Surrey BC|yvr", "Montreal|Montréal|yul", "Calgary||yyc", "Ottawa|Kanata|yow", "Edmonton||yeg", "Waterloo|Kitchener,Cambridge ON|kw", "Quebec City|Québec|yqb", "Winnipeg||yww", "Halifax||yhz", "Victoria BC|Victoria||yyj|m"]),
  C("QA", "Qatar", "qatar", "QAR", ["qatar"], ["Doha|Al Dafna,West Bay,Lusail|doha", "Lusail||doha", "Al Wakrah|Wakra|wakra", "Al Khor|Al Khor City|khor", "Al Rayyan|Rayyan|doha", "Umm Salal||doha|m"]),
  C("KW", "Kuwait", "kuwait", "KWD", ["kuwait"], ["Kuwait City|Al Kuwait|kwt", "Hawalli|Salmiya,Salmiyah|kwt", "Farwaniya|Al Farwaniyah|kwt", "Al Ahmadi|Ahmadi,Fahaheel|ahm", "Jahra|Al Jahra|jah|m", "Mubarak Al-Kabeer||kwt|m"]),
  C("BH", "Bahrain", "bahrain", "BHD", ["bahrain"], ["Manama|Seef,Juffair,Diplomatic Area|bh", "Riffa||bh", "Muharraq|Hidd|bh", "Isa Town||bh|m", "Sitra||bh|m", "Hamad Town||bh|m"]),
  C("OM", "Oman", "oman", "OMR", ["oman", "sultanate of oman"], ["Muscat|Seeb,Bawshar,Mutrah,Al Khuwair|msc", "Salalah||sll", "Sohar||soh", "Nizwa||niz", "Sur||sur|m", "Barka||msc|m"]),
  C("EG", "Egypt", "egypt", "EGP", ["egypt"], ["Cairo|New Cairo,Nasr City,Maadi,Heliopolis,Smart Village,6th of October,Sheikh Zayed|gcairo", "Giza|Dokki,Mohandessin|gcairo", "Alexandria|Alex|alex", "Mansoura||mans", "Tanta||tanta|m", "Port Said||ps|m", "Hurghada||hrg", "Sharm El Sheikh||ssh|m"]),
  C("BD", "Bangladesh", "bangladesh", "BDT", ["bangladesh"], ["Dhaka|Dhanmondi,Gulshan,Banani,Uttara,Mirpur,Motijheel|dac", "Chattogram|Chittagong|ctg", "Khulna||khl", "Sylhet||syl", "Rajshahi||raj", "Gazipur||dac", "Narayanganj||dac|m", "Comilla|Cumilla||cml|m"]),
  C("LK", "Sri Lanka", "sri-lanka", "LKR", ["sri lanka", "srilanka"], ["Colombo|Colombo 3,Colombo 7|cmb", "Kandy||kdy", "Galle||gal", "Jaffna||jaf", "Negombo||cmb", "Kurunegala||kur|m", "Moratuwa|Dehiwala,Mount Lavinia|cmb|m"]),
  C("MY", "Malaysia", "malaysia", "MYR", ["malaysia"], ["Kuala Lumpur|KL,Bangsar,Mont Kiara,Cheras|klang", "Petaling Jaya|PJ|klang", "Shah Alam||klang", "Cyberjaya|Putrajaya|klang", "Selangor|Subang Jaya,Puchong|klang", "Penang|George Town,Bayan Lepas|pen", "Johor Bahru|JB,Iskandar Puteri|jb", "Kota Kinabalu||kk", "Kuching||kch", "Ipoh||ipo|m"]),
  C("NL", "Netherlands", "netherlands", "EUR", ["netherlands", "holland", "the netherlands", "nederland"], ["Amsterdam|Amstelveen,Schiphol|ams", "Rotterdam||rtm", "The Hague|Den Haag|hag", "Utrecht||utr", "Eindhoven||ein", "Groningen||grq", "Delft||rtm|m", "Leiden||hag|m"]),
  C("FR", "France", "france", "EUR", ["france"], ["Paris|La Défense,Île-de-France,Ile-de-France|par", "Lyon||lys", "Marseille||mrs", "Toulouse||tls", "Nice|Sophia Antipolis|nce", "Nantes||nte", "Bordeaux||bod", "Lille||lil", "Strasbourg||sxb", "Montpellier||mpl"]),
  C("PL", "Poland", "poland", "PLN", ["poland", "polska"], ["Warsaw|Warszawa|waw", "Krakow|Kraków,Cracow|krk", "Wroclaw|Wrocław|wro", "Gdansk|Gdańsk,Gdynia,Sopot,Tricity|gdn", "Poznan|Poznań|poz", "Lodz|Łódź|lod", "Katowice||kat", "Lublin||lub|m", "Szczecin||szc|m", "Bydgoszcz||byd|m"]),
  C("TR", "Turkey", "turkey", "TRY", ["turkey", "türkiye", "turkiye"], ["Istanbul|İstanbul|ist", "Ankara||ank", "Izmir|İzmir|izm", "Bursa||bur", "Antalya||ayt", "Adana||ada|m", "Konya||kon|m", "Gaziantep||gzt|m"]),
  C("KZ", "Kazakhstan", "kazakhstan", "KZT", ["kazakhstan", "казахстан"], [
    "Almaty|Алматы,Alma-Ata|alm", "Astana|Астана,Nur-Sultan,Нур-Султан|ast", "Shymkent|Шымкент|shy", "Karaganda|Караганда|krg", "Aktobe|Актобе|akt", "Atyrau|Атырау|aty", "Pavlodar|Павлодар|pav|m", "Oskemen|Усть-Каменогорск,Ust-Kamenogorsk|osk|m"]),
  C("IE", "Ireland", "ireland", "EUR", ["ireland", "republic of ireland", "éire"], [
    "Dublin|Dún Laoghaire,Sandyford,Citywest|dub", "Cork||ork", "Galway||gwy", "Limerick||lim", "Waterford||wat", "Drogheda||dro|m", "Dundalk||dun|m", "Kilkenny||kil|m"]),
];
