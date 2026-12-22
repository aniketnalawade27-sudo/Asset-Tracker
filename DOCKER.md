# AssetFlow web image

Build from the **integrated checkout** on a machine with an approved Docker engine:

```sh
cd "/Users/aniketnalawade/Asset Tracking App/.worktrees/jamf"
docker build -t assetflow-web:pilot .
docker run --rm assetflow-web:pilot id
```

The last command should report the non-root `node` user and group. Only the build stage installs compilation tools. The runtime uses Node 22 and the production dependencies, not Electron. For an x86-64 Linux staging host, build with `docker buildx build --platform linux/amd64 --load -t assetflow-web:pilot .`.

## Start an isolated local pilot

```sh
docker volume create assetflow-pilot-data
docker run -d --name assetflow-pilot --cap-drop=ALL --security-opt=no-new-privileges \
  -p 127.0.0.1:4180:8080 \
  -v assetflow-pilot-data:/var/lib/assetflow \
  assetflow-web:pilot
```

Open [AssetFlow pilot](http://127.0.0.1:4180/). A new volume starts empty; restarting the container or reusing the same volume retains the SQLite database. Use `docker stop assetflow-pilot` and `docker start assetflow-pilot` to stop/start it. Do not mount the live Mac database, share the volume between replicas, or delete the volume to stop the app.

The image contains no local database, backups or credentials. Scheduled sync is off by default. This pilot is not an authenticated shared deployment: keep the loopback port binding until real identity and access controls are in place. Do not publish it as a public Cloud Run service with a database on the container filesystem.
