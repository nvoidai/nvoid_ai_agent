/**
 * 250+ skills. Line format:  Name | alias1, alias2 | category
 * Aliases are matched as whole words/phrases in job titles and descriptions (after the same folding as titles:
 * "Node.js" -> nodejs, "C++" -> cpp, "Spring Boot" -> springboot). Avoid ambiguous one-letter words (go, r, c).
 */
export interface SkillDef { name: string; slug: string; aliases: string[]; category: string }
const RAW: Record<string, string[]> = {
  "Languages": ["Java", "JavaScript|js,ecmascript", "TypeScript|ts", "Python", "PHP", "C++", "C#|csharp", "C Language|embedded c", "Golang|go lang", "Rust", "Kotlin", "Swift", "Dart", "Ruby", "Scala", "Perl", "Lua", "Haskell", "Elixir", "Erlang", "Clojure", "Groovy", "R Programming|rstudio", "MATLAB", "Objective-C", "VB.NET|vb dotnet,visual basic", "COBOL", "Fortran", "Assembly|assembly language", "Bash|shell scripting,shell script", "PowerShell", "Solidity", "SQL", "PL/SQL|plsql", "T-SQL|tsql", "GraphQL", "HTML|html5", "CSS|css3"],
  "Frontend": ["React|reactjs,react js", "Next.js|nextjs", "Angular|angularjs", "Vue.js|vuejs,vue", "Nuxt.js|nuxt", "Svelte|sveltekit", "Redux", "jQuery", "Tailwind CSS|tailwind", "Bootstrap", "Sass|scss", "Webpack", "Vite", "Material UI|mui", "Storybook", "Three.js|threejs,three js", "D3.js|d3js,d3 js", "Gatsby", "Ember.js|emberjs", "Web Components"],
  "Backend": ["Node.js|nodejs,node js", "Express.js|expressjs,express js", "NestJS|nest js", "Spring Boot|springboot", "Spring Framework|spring mvc,spring cloud", "Hibernate|jpa", "Django", "Flask", "FastAPI", "Laravel", "Symfony", "CodeIgniter", "Ruby on Rails|rails", "ASP.NET|aspdotnet,asp net", ".NET Core|dotnet core,dotnet", "Microservices|microservice", "REST API|restful,rest apis,restful apis", "gRPC", "WebSockets|websocket", "Kafka|apache kafka", "RabbitMQ", "Elasticsearch|elastic search,opensearch", "Redis", "Celery", "Gin|gin gonic", "Quarkus", "Micronaut", "Play Framework", "Deno", "Strapi", "Socket.io|socketio"],
  "Mobile": ["Flutter", "React Native|reactnative", "Android|android sdk", "iOS|ios development", "SwiftUI", "Jetpack Compose", "Xamarin", "Ionic", "Cordova|phonegap", "Kotlin Multiplatform|kmm", "Unity", "Unreal Engine|unreal", "Firebase", "App Store Optimization|aso", "Mobile Testing|appium"],
  "Databases": ["PostgreSQL|postgres,postgresql", "MySQL", "MariaDB", "MongoDB|mongo", "Oracle Database|oracle db,oracle", "SQL Server|mssql,microsoft sql server", "SQLite", "DynamoDB", "Cassandra", "Neo4j", "Couchbase", "Snowflake", "BigQuery", "Redshift", "ClickHouse", "Hive", "Db2", "Firestore", "Supabase", "Database Administration|dba"],
  "Cloud & DevOps": ["AWS|amazon web services", "Azure|microsoft azure", "Google Cloud|gcp,google cloud platform", "Docker", "Kubernetes|k8s", "Terraform", "Ansible", "Jenkins", "GitHub Actions", "GitLab CI|gitlab", "CI/CD|cicd,ci cd", "Helm", "Prometheus", "Grafana", "Datadog", "Nginx", "Linux", "Unix", "Git", "GitHub", "Bitbucket", "AWS Lambda|serverless", "EC2", "S3", "CloudFormation", "ArgoCD", "OpenShift", "Puppet", "Chef", "Vagrant", "Istio", "Splunk", "ELK Stack|elk,kibana,logstash", "Site Reliability|sre", "Hostinger"],
  "Data & AI": ["Machine Learning|ml", "Deep Learning", "Artificial Intelligence|ai", "TensorFlow", "PyTorch", "Keras", "scikit-learn|scikit learn,sklearn", "Pandas", "NumPy", "Apache Spark|spark,pyspark", "Hadoop", "Airflow", "dbt", "Databricks", "Power BI|powerbi", "Tableau", "Looker", "Excel|advanced excel,ms excel", "NLP|natural language processing", "Computer Vision|opencv", "Generative AI|genai,gen ai", "LLM|llms,large language models", "LangChain", "OpenAI", "Hugging Face|huggingface", "MLOps", "Data Engineering", "Data Science", "Data Analysis|data analytics", "ETL", "Data Warehousing|data warehouse", "Statistics|statistical analysis", "A/B Testing|ab testing", "Reinforcement Learning", "Recommendation Systems"],
  "Testing & Security": ["Selenium", "Cypress", "Playwright", "JUnit", "Jest", "Postman", "JMeter", "TestNG", "Cucumber|bdd", "Manual Testing", "Test Automation|automation testing", "Performance Testing", "Penetration Testing|pentesting,pentest", "OWASP", "SIEM", "Cybersecurity|cyber security,information security,infosec", "Network Security", "Cloud Security", "Identity and Access Management|iam", "Vulnerability Assessment", "ISO 27001", "SOC 2|soc2"],
  "Platforms & CMS": ["WordPress", "Shopify", "Magento", "WooCommerce", "Drupal", "Joomla", "Webflow", "Salesforce", "SAP", "SAP ABAP|sapabap,abap", "SAP HANA", "SAP FICO|fico", "SAP MM", "Oracle EBS", "ServiceNow", "Workday", "Dynamics 365|dynamics crm", "HubSpot", "Zoho", "NetSuite", "Odoo", "Power Apps|powerapps", "SharePoint", "Jira", "Confluence", "Tally|tally erp", "QuickBooks", "Xero"],
  "Design": ["Figma", "Adobe XD", "Sketch", "Photoshop", "Illustrator", "After Effects", "Premiere Pro", "InDesign", "Canva", "Blender", "AutoCAD", "SolidWorks", "Revit", "CATIA", "UI/UX|uiux,ux design,ui design", "Wireframing|wireframes,prototyping", "Motion Graphics", "Video Editing", "Typography", "Design Systems|design system"],
  "Marketing": ["SEO|search engine optimization", "Technical SEO", "Google Analytics|ga4", "Google Ads|adwords", "Facebook Ads|meta ads", "PPC|pay per click", "SEM", "Content Marketing", "Copywriting", "Social Media Marketing|smm", "Email Marketing", "Marketing Automation", "Performance Marketing", "Affiliate Marketing", "Influencer Marketing", "Google Tag Manager|gtm", "Mailchimp", "Brand Management", "Digital Marketing", "Growth Hacking", "Public Relations|pr", "CRM", "Lead Generation", "Content Writing", "Video Marketing", "Market Research"],
  "Business": ["Business Development|bizdev", "Sales", "B2B Sales", "Account Management", "Negotiation", "Project Management", "Agile", "Scrum", "Kanban", "Product Management", "Product Roadmap", "Business Analysis", "Stakeholder Management", "Strategic Planning", "Operations Management", "Supply Chain", "Procurement", "Logistics", "Customer Success", "Customer Support", "Technical Support", "Recruitment|talent acquisition", "Payroll", "HR Operations", "Training and Development", "Six Sigma", "Lean Manufacturing", "PMP", "ITIL", "Vendor Management", "Risk Management", "Entrepreneurship|startup", "Billing", "Fundraising"],
  "Finance & Compliance": ["Accounting", "Financial Analysis", "Financial Modeling", "GST", "Taxation|tax", "Auditing|audit", "Bookkeeping", "Accounts Payable", "Accounts Receivable", "Budgeting", "Forecasting", "IFRS", "GAAP", "Treasury", "Investment Banking", "Equity Research", "Credit Analysis", "Compliance", "AML|anti money laundering", "KYC", "Insurance", "Banking"],
  "Engineering & Other": ["Embedded Systems|embedded", "IoT|internet of things", "PLC", "SCADA", "VLSI", "FPGA", "Verilog", "RTOS", "AUTOSAR", "CAN Bus", "Robotics", "ROS", "3D Printing", "CAD", "HVAC", "Electrical Design", "Structural Analysis", "Quality Control", "Blockchain", "Web3", "Smart Contracts", "AR/VR|augmented reality,virtual reality", "Game Development", "Technical Writing", "Teaching", "Nursing", "Healthcare"],
};
import { foldText, slugify } from "../titles.js";
export const SKILLS: SkillDef[] = Object.entries(RAW).flatMap(([category, lines]) => lines.map((l): SkillDef => {
  const [name, al = ""] = l.split("|");
  return { name: name.trim(), slug: slugify(name), category, aliases: [...new Set([name, ...al.split(",")].map((a) => foldText(a)).filter(Boolean))] };
}));
// alias (folded, 1-3 words) -> skill slugs
const BY_ALIAS = new Map<string, string[]>();
for (const s of SKILLS) for (const a of s.aliases) BY_ALIAS.set(a, [...new Set([...(BY_ALIAS.get(a) ?? []), s.slug])]);
const BY_SLUG = new Map(SKILLS.map((s) => [s.slug, s]));
export const getSkill = (slug: string) => BY_SLUG.get(slug);

/** Skills mentioned in a text (title counts fully, description is searched as well). Linear in text length. */
export function detectSkills(text: string, max = 12): string[] {
  const w = foldText(text).split(" ").filter(Boolean).slice(0, 700);
  const out = new Set<string>();
  for (let i = 0; i < w.length && out.size < max; i++) {
    for (let n = 1; n <= 3 && i + n <= w.length; n++) for (const s of BY_ALIAS.get(w.slice(i, i + n).join(" ")) ?? []) out.add(s);
  }
  return [...out];
}
/** User input -> skill slug ("node js", "Node.js", "nodejs" all work). */
export function resolveSkill(input: string): string | undefined {
  const f = foldText(input);
  return BY_ALIAS.get(f)?.[0] ?? (BY_SLUG.has(slugify(input)) ? slugify(input) : undefined);
}
