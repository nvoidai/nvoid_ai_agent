module.exports = {
    apps: [
        {
            name: "nvoid-ai-agent",
            cwd: "/opt/nvoidai/agent",
            script: "npm",
            args: "start",
            interpreter: "none",
            instances: 1,
            exec_mode: "fork",
            version: "1.0.0",
            autorestart: true,
            watch: false,
            max_memory_restart: "2G",
            time: true,
            env: {
                NODE_ENV: "production",
                PORT: 3100,
                HOST: "127.0.0.1"
            }
        }
    ]
};